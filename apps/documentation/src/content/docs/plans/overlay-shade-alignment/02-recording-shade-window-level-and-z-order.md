---
title: "02: Recording Shade Window Level & Z-Order on macOS"
description: Elevate RecordingShadeWindow above the macOS menu bar using screen-saver relativeLevel -1 while staying strictly beneath the control bar and camera bubble.
sidebar:
  order: 2
---

# Issue 02: Recording Shade Window Level & Z-Order on macOS

## 1. Problem Statement

`RecordingShadeWindow` currently configures its macOS window level as `"status"` (`apps/kaipu-record/src/main/recording/recording-shade-window.ts:186`):

```ts
window.setAlwaysOnTop(true, "status");
```

This level was chosen so the shade sits beneath `ControlBarWindow` (`control-bar-window.ts:99`) and `CameraBubbleWindow` (`camera-bubble-window.ts:121`), which both use `"screen-saver"`, and is pinned by `apps/kaipu-record/src/main/recording/floating-window-policy.test.ts:119-120`.

However, on macOS Cocoa window levels:

| Electron level string                                                  | Cocoa constant                 | Numeric level | Above Menu Bar?                     | Above Full-Screen Apps?            |
| ---------------------------------------------------------------------- | ------------------------------ | ------------- | ----------------------------------- | ---------------------------------- |
| `"floating"` (constructor `alwaysOnTop: true`)                         | `NSFloatingWindowLevel`        | `3`           | No                                  | No                                 |
| `"main-menu"`                                                          | `NSMainMenuWindowLevel`        | `24`          | Same tier                           | No                                 |
| `"status"` (**current shade**)                                         | `NSStatusWindowLevel`          | `25`          | Constrained by AppKit to `workArea` | Unreliable over full-screen Spaces |
| `"pop-up-menu"`                                                        | `NSPopUpMenuWindowLevel`       | `101`         | Yes                                 | Partial                            |
| `"screen-saver"` with `relativeLevel: -1` (**proposed shade**)         | `NSScreenSaverWindowLevel - 1` | `999`         | **Yes**                             | **Yes**                            |
| `"screen-saver"` with `relativeLevel: 0` (control bar & camera bubble) | `NSScreenSaverWindowLevel`     | `1000`        | **Yes**                             | **Yes**                            |

Two defects stem directly from `"status"` and constructor ordering:

1. **Menu-bar frame clamping:** AppKit's `constrainFrameRect(_:to:)` clamps `"status"`-level windows below the macOS menu bar / notch (`y = workArea.y`, `height = workArea.height`). For **whole-display recording**, `.displayBorder` (`inset: 0`) begins below the menu bar instead of framing the full screen; for **area recording**, the shade window cannot paint over the top strip if the user selected near the top edge, and its bottom is cut short by the menu-bar height.
2. **Constructor-time `alwaysOnTop: true` clamp:** `ensureWindow()` passes `alwaysOnTop: true` in `new BrowserWindow({ ... })` (`recording-shade-window.ts:172`), which initializes the `NSPanel` at `NSFloatingWindowLevel` (`3`) _before_ `setAlwaysOnTop()` runs on line 186. On first creation, AppKit clamps the initial bounds before the higher level is ever applied, and `ensureWindow()` does not re-apply `setBounds(bounds)` after raising the level.

---

## 2. Architectural Goal

Place `RecordingShadeWindow` above the macOS menu bar and full-screen app surfaces so it genuinely covers `display.bounds`, while guaranteeing it remains **strictly underneath** `ControlBarWindow` and `CameraBubbleWindow` on both macOS and Windows.

---

## 3. Detailed Design

### 3.1 Use `setAlwaysOnTop(true, "screen-saver", -1)` on macOS

Electron's `BrowserWindow.setAlwaysOnTop(flag, level, relativeLevel)` exposes Cocoa's integer offset relative to a named `NSWindow.Level`:

- **`RecordingShadeWindow`** (`apps/kaipu-record/src/main/recording/recording-shade-window.ts`):
  ```ts
  if (process.platform === "darwin") {
    // One sub-layer under the control bar and camera bubble ("screen-saver", 0)
    // so they are never dimmed, while staying above the menu bar and full-screen apps.
    window.setAlwaysOnTop(true, "screen-saver", -1);
  } else {
    window.setAlwaysOnTop(true, "screen-saver");
  }
  ```
- **`ControlBarWindow`** (`control-bar-window.ts:99`) and **`CameraBubbleWindow`** (`camera-bubble-window.ts:121`):
  - Remain at `setAlwaysOnTop(true, "screen-saver")` (default `relativeLevel = 0`, Cocoa level `1000`).
  - Strictly above `RecordingShadeWindow` (`999`) at the WindowServer level on macOS — **no dimming or z-fighting possible**.
  - On Windows (where `level` and `relativeLevel` are ignored and z-order follows show/top order), `recording-hub.ts` already calls `raiseFloating()` (`bar.raise()` + `cameraBubble.raise()`) via `shade.show(..., raiseFloating)`. That contract stays unchanged.
- **Compliance with Apple guidance:** Apple advises against exceeding `NSScreenSaverWindowLevel + 1` (which can cover Force Quit or system sheets). Using `relativeLevel: -1` stays **below** `screen-saver` (`999 < 1000`), never crossing into restricted levels.

### 3.2 Remove Ambiguous Constructor Clamping Order

In `RecordingShadeWindow.ensureWindow()` (`recording-shade-window.ts:155-190`):

1. Do **not** rely on the initial `BrowserWindow` constructor bounds surviving macOS's `NSFloatingWindowLevel` initialization.
2. Elevate the window level **first** (`setAlwaysOnTop(true, "screen-saver", -1)`), **then** apply `window.setBounds(bounds)` — so `setBounds` executes after the `NSPanel` is already at level `999`.
3. Re-read `window.getBounds()` after `setBounds()` (connecting directly to [Issue 01](./01-window-origin-offset-contract/)) so that even on a notched MacBook configuration where macOS reserves the hardware housing strip above the menu bar, any remaining residual offset is transparently compensated in `RecordingShadeView.windowOffset`.

### 3.3 Update `floating-window-policy.test.ts`

`apps/kaipu-record/src/main/recording/floating-window-policy.test.ts:114-125` currently asserts:

```ts
expect(window.setAlwaysOnTop).toHaveBeenCalledWith(true, "status");
```

Update this policy test to pin the new invariant explicitly:

- On `darwin`: `RecordingShadeWindow` calls `setAlwaysOnTop(true, "screen-saver", -1)` (and `ControlBarWindow` / `CameraBubbleWindow` remain at `"screen-saver"` with default `0`).
- Assert call order: `setAlwaysOnTop` runs **before** the post-creation `setBounds` call.

---

## 4. Rejected Alternatives

| Alternative                                                                                                    | Why Rejected                                                                                                                                                                                                                                                     |
| -------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Keep `"status"` and only rely on Issue 01's offset compensation                                                | Fixes area-border vertical drift when inside `workArea`, **but** leaves whole-display `.displayBorder` stuck below the menu bar (the exact bug visible in whole-screen takes), clips areas drawn near the top of the screen, and breaks over full-screen Spaces. |
| Use `"pop-up-menu"` (`101`)                                                                                    | Clears the menu bar on regular Spaces, but still sits below full-screen app / Keynote presentation layers (`screen-saver` tier) where `CaptureOverlayWindows`, `ControlBarWindow`, and `CameraBubbleWindow` live.                                                |
| Elevate `ControlBarWindow` / `CameraBubbleWindow` to `("screen-saver", +1)` and shade to `("screen-saver", 0)` | Unnecessarily pushes user controls above `NSScreenSaverWindowLevel`, risking overlap with macOS system security/Force Quit overlays; `(-1, 0)` achieves identical separation while staying at or below `screen-saver`.                                           |
| Native Objective-C swizzle of `NSWindow.constrainFrameRect:toScreen:`                                          | Adds a native ABI-coupled addon violating Kaipu's no-unnecessary-native-module stance (ADR 0030) for something Electron's built-in `relativeLevel` + Issue 01's offset contract already solves cleanly.                                                          |

---

## 5. Files to Change

| File                                                                  | Change                                                                                                                                    |
| --------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/kaipu-record/src/main/recording/recording-shade-window.ts`      | Use `setAlwaysOnTop(true, "screen-saver", -1)` on `darwin`; call `setBounds(bounds)` after `setAlwaysOnTop`; update file docblock comment |
| `apps/kaipu-record/src/main/recording/floating-window-policy.test.ts` | Pin `("screen-saver", -1)` on `darwin` and verify level is set before post-creation bounds                                                |
| `apps/kaipu-record/src/main/recording/recording-shade-window.test.ts` | Update `setAlwaysOnTop` assertions and verify bounds ordering                                                                             |

---

## 6. Verification & Test Plan

- **Automated tests:**
  - `floating-window-policy.test.ts`: verifies `RecordingShadeWindow` uses `type: "panel"`, `setAlwaysOnTop(true, "screen-saver", -1)`, `skipTransformProcessType: true`, `setContentProtection(true)`, `setIgnoreMouseEvents(true)`.
  - `floating-window-policy.test.ts` (Windows branch): verifies non-darwin path omits `type: "panel"` and does not rely on macOS `relativeLevel`.
- **Manual macOS QA:**
  - Start a **whole-display** recording on the MacBook built-in screen and external 27" monitor: confirm the 3 px pink `.displayBorder` frames the full screen (no dead band at the top below the menu bar) and does not dim the `ControlBarWindow` or `CameraBubbleWindow`.
  - Start an **area** recording with the top border near the top of the screen: confirm the pink border does not jump down when transitioning from `FrameBox` to `RecordingShade`, and the control bar stays crisp and clickable above the dim layer.
