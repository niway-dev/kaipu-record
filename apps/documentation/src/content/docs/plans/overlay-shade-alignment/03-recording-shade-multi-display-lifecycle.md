---
title: "03: Recording Shade Multi-Display Lifecycle & Resize Safety"
description: Fix cross-monitor height/size distortion when RecordingShadeWindow moves between the built-in MacBook display and an external 27-inch monitor.
sidebar:
  order: 3
---

# Issue 03: Recording Shade Multi-Display Lifecycle & Resize Safety

## 1. Problem Statement

`RecordingShadeWindow` currently owns a **single** `BrowserWindow` instance (`this.window`) that is created once at startup via `prewarm()` (`apps/kaipu-record/src/main/recording/recording-shade-window.ts:60-63`):

```ts
prewarm(): void {
  if (this.disposed) return;
  this.ensureWindow(screen.getPrimaryDisplay().bounds);
}
```

That window is constructed with `resizable: false` and `movable: false` (`recording-shade-window.ts:166-167`). When the user later starts recording on a secondary monitor — for example, moving from the built-in MacBook Retina panel (`1512×982`, `scaleFactor: 2`) to an external 27" monitor (`2560×1440`, `scaleFactor: 1` or `2`, or a different logical height) — `show()` reuses the primary-display window and calls:

```ts
const window = this.ensureWindow(display.bounds);
window.setBounds(display.bounds);
```

This fails in two well-known macOS Electron/Chromium ways:

1. **`setBounds()` on a `resizable: false` `NSPanel` across displays with different dimensions or `scaleFactor`:**
   - Setting `resizable: false` locks native Cocoa/Chromium view sizing constraints to the window's initial size. Calling `setBounds()` with a new width/height across display boundaries can leave the window stuck at the primary display's height (or mis-scaled after the backing scale factor changes), while the shade renderer paints CSS coordinates for the target display.
   - Ironically, `resizable: false` provides **zero** user-facing protection here: `RecordingShadeWindow` already sets `frame: false`, `focusable: false`, and `setIgnoreMouseEvents(true)`. A user can never interact with or drag the window border.
2. **Stale bounds when display metrics change mid-take or between takes:**
   - `recording-hub.ts:427-429` listens to `display-removed` and `display-metrics-changed` to invalidate `screenSources` and drop stale areas when idle, but **never notifies `RecordingShadeWindow`**. If display resolution, scaling, or arrangement changes (e.g., plugging/unplugging the 27" monitor, waking from sleep, toggling Display Scaling), the prewarmed shade window still holds the old backing scale and bounds.

---

## 2. Architectural Goal

Guarantee that `RecordingShadeWindow` always matches the exact target display's dimensions and backing `scaleFactor` — whether recording on the primary MacBook display, an external 27" monitor, or alternating takes between both — with zero height distortion and minimal startup latency.

---

## 3. Detailed Design

### 3.1 Carry `scaleFactor` on `ShadeDisplay`

Extend `ShadeDisplay` (`apps/kaipu-record/src/main/recording/recording-shade-window.ts:11-14`) to optionally carry `scaleFactor`:

```ts
export interface ShadeDisplay {
  id: number;
  bounds: { x: number; y: number; width: number; height: number };
  scaleFactor?: number;
}
```

Every `Electron.Display` passed from `recording-hub.ts` already includes `scaleFactor` (no caller changes required beyond keeping mocks compatible via optionality).

### 3.2 Safe Bounds Application & Display/Scale Change Strategy

Track the display identity and backing scale of the active shade window:

```ts
private windowDisplayId: number | null = null;
private windowScaleFactor: number | null = null;
```

Apply a two-layer defense in `RecordingShadeWindow`:

1. **Allow programmatic resizing on macOS (`resizable: true` when click-through & frameless, or scoped unlock):**
   - Because the shade is `frame: false`, `focusable: false`, and `setIgnoreMouseEvents(true)`, the OS never exposes resize handles to the user.
   - To keep tests and cross-platform semantics explicit, create the window with `resizable: process.platform === "darwin"` **or** wrap `setBounds()` in a helper `applyDisplayBounds(window, bounds)`:
     ```ts
     private applyDisplayBounds(window: BrowserWindow, bounds: ShadeDisplay["bounds"]): void {
       // macOS refuses or distorts cross-display resizing on a non-resizable NSPanel.
       if (process.platform === "darwin") {
         window.setResizable(true);
         window.setBounds(bounds);
         window.setResizable(false);
       } else {
         window.setBounds(bounds);
       }
     }
     ```
   - Using `setResizable(true)` → `setBounds(bounds)` → `setResizable(false)` preserves `resizable: false` while idle/visible, passes any policy assertion checking non-resizable state, and unblocks Cocoa's frame resize path during `setBounds()`.
2. **Recreate on `scaleFactor` change or post-`setBounds` dimension mismatch:**
   - When `show(display, ...)` targets a display whose `scaleFactor` differs from `this.windowScaleFactor` (mixed-DPI MacBook `2x` ↔ external 27" `1x`), **destroy and recreate** the shade window directly on `display.bounds` instead of migrating a Chromium compositor surface across backing scales.
   - After `applyDisplayBounds(window, display.bounds)` on a reused window, immediately verify `const actual = window.getBounds()`:
     - If `actual.width !== display.bounds.width` or `actual.height !== display.bounds.height` (beyond any expected OS work-area height clamp when `actual.y > display.bounds.y` — specifically, if `actual.width !== display.bounds.width` or `actual.y === display.bounds.y && actual.height !== display.bounds.height`), **recreate the window fresh** on `display.bounds`!
   - Why this works:
     - Same-display consecutive takes (the 95% case) stay **instant** (`countdown shade reused`, zero reload).
     - Same-scale cross-monitor transitions succeed cleanly via `setResizable(true)` + `setBounds(bounds)` and self-heal if AppKit ever refuses the resize.
     - Mixed-DPI transitions (e.g., `2x` MacBook ↔ `1x` 27") cleanly spin up a fresh surface at the exact target backing scale rather than suffering Chromium DPI blur/height lock.
3. **Sync `windowOffset` after bounds settle:**
   - After `applyDisplayBounds()` (and after `showInactive()` in `present()`, since macOS can re-evaluate constraints on order-in), read `window.getBounds()` and emit the fresh `windowOffset` via Issue 01's contract.

### 3.3 React to Display Topology Changes (`display-metrics-changed`)

In `recording-hub.ts:423-429` (`onDisplaysChanged`):

- Add `shade.onDisplaysChanged()` (or `shade.realignIfVisible(displays)`):
  - **When hidden (idle):** if the prewarmed window's display no longer exists or its `bounds`/`scaleFactor` changed, drop the prewarmed window and re-run `prewarm()` on the current primary display so the next take never inherits stale pre-sleep / pre-dock geometry.
  - **When visible (active recording or countdown):** look up the active `display.id` in `screen.getAllDisplays()`, re-apply `applyDisplayBounds(window, updated.bounds)`, and resend `windowOffset` so the shade tracks display metric updates immediately.

---

## 4. Rejected Alternatives

| Alternative                                                                      | Why Rejected                                                                                                                                                                                                                                         |
| -------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Keep a pool of one prewarmed `RecordingShadeWindow` per connected display        | Wastes a full Chromium renderer process per monitor for the entire lifetime of Kaipu (even when the user never records), and still requires teardown/recreation on display add/remove/scale change.                                                  |
| Destroy the shade window after every single take (no prewarming)                 | Re-introduces the renderer startup latency on the countdown that `prewarm()` was explicitly designed to eliminate (`markRecordTiming("countdown shade reused")`).                                                                                    |
| Only set `setBounds()` twice in a row (common Electron workaround for mixed DPI) | Brittle on macOS when `resizable: false` is active; double-`setBounds` works around Windows mixed-DPI scaling bugs, not Cocoa's non-resizable `NSPanel` size lock. Recreating on `scaleFactor` mismatch + unlocking `setResizable` is deterministic. |

---

## 5. Files to Change

| File                                                                  | Change                                                                                                                                                                                          |
| --------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/kaipu-record/src/main/recording/recording-shade-window.ts`      | Add optional `scaleFactor` to `ShadeDisplay`; add `applyDisplayBounds()` with `setResizable` toggle on `darwin`; recreate on `scaleFactor` mismatch or failed resize; add `onDisplaysChanged()` |
| `apps/kaipu-record/src/main/recording/recording-hub.ts`               | Call `shade.onDisplaysChanged()` inside `onDisplaysChanged` (`line 423`)                                                                                                                        |
| `apps/kaipu-record/src/main/recording/recording-shade-window.test.ts` | Add multi-display, mixed-`scaleFactor`, `setResizable` ordering, resize-mismatch fallback, and `onDisplaysChanged` tests                                                                        |
| `apps/kaipu-record/src/main/recording/floating-window-policy.test.ts` | Add `setResizable` and `getBounds` spies to `FakeWindow`                                                                                                                                        |

---

## 6. Verification & Test Plan

- **Automated unit tests (`recording-shade-window.test.ts`):**
  1. **Same display reuse:** `prewarm()` on primary (`1512×982`, `scale: 2`) → `show()` on primary → reuses single window, no destroy, calls `setResizable(true)` → `setBounds(...)` → `setResizable(false)` on `darwin`.
  2. **Cross-display same scale:** `prewarm()` on primary (`1512×982`, `scale: 2`) → `show()` on external (`2560×1440`, `scale: 2`) → resizes cleanly via `setResizable` toggle; if `getBounds()` reports stuck old height (`982`), automatically destroys and recreates a fresh window at `2560×1440`.
  3. **Cross-display mixed scale:** `prewarm()` on primary (`scale: 2`) → `show()` on external (`scale: 1`) → destroys primary window and creates a fresh window on external display bounds.
  4. **`onDisplaysChanged()` while idle:** primary resolution changes → drops stale prewarmed window and re-prewarms with new bounds.
- **Manual macOS QA:**
  - Launch Kaipu with MacBook + external 27" monitor attached.
  - Record an area on the MacBook, stop, then immediately record an area on the 27" monitor, stop, then record back on the MacBook.
  - Measure border alignment against a static on-screen UI rectangle on **both** displays: border width, height, and vertical position must match `FrameBox` pixel-for-pixel.
