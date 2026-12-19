---
title: "Overlay & Recording Shade Alignment — Overview"
description: Architecture audit and ordered 5-issue remediation plan for macOS selection-to-recording border drift, multi-display height distortion, and Spaces transitions.
sidebar:
  order: 0
---

# Overlay & Recording Shade Alignment — Architecture Audit & Plan

## 1. Executive Summary

When a user selects a recording area with `FrameBox` on macOS and starts recording, the recording border (`RecordingShadeWindow`) shifts vertically and/or changes height relative to the selection just drawn. The defect reproduces across three distinct user scenarios:

1. **Built-in notched MacBook display** — both whole-display and area recording frames shift downward below the macOS menu bar and lose height at the bottom edge.
2. **External 27" monitor** (mixed resolution and/or `scaleFactor` with the built-in display) — the recording border shifts vertically and distorts in height/width when the prewarmed shade window moves off the primary display.
3. **Switching macOS Spaces (`Control + Left/Right`)** — moving to another desktop Space or a full-screen app Space causes stale geometry, height changes, or misaligned borders when selection starts or transitions into recording.

**Core architectural finding:** Both `CaptureOverlayWindows` and `RecordingShadeWindow` assume an unverified invariant — that requesting `display.bounds` in Electron yields a window whose origin `(0, 0)` equals `(display.bounds.x, display.bounds.y)` and whose size equals `(display.bounds.width, display.bounds.height)`. On macOS, AppKit (`NSWindow.constrainFrameRect(_:to:)`) silently violates this assumption whenever window level, non-resizable panel constraints, cross-display scale transitions, or Space work-area transitions intervene. Neither window reads back its actual OS bounds, so visual chrome (`RecordingShade`) and potentially the recorded crop itself (`area.rect` → `area-crop.ts` / `main.swift --source-rect`) drift out of alignment.

---

## 2. Coordinate Pipeline & Failure Points

```mermaid
flowchart LR
  D["Electron Display.bounds & workArea"] --> O["CaptureOverlayWindows (createOverlay / reveal)"]
  O -->|"Assumes origin == display.bounds (Bug 3 & 4)"| FB["FrameBox renderer (clientX, clientY)"]
  FB -->|"OverlayAnswer rect (display-relative DIP)"| SA["sanitizeArea & RecordingHub"]
  SA -->|"area.rect"| CROP["Encoder crop (area-crop.ts / main.swift)"]
  SA -->|"display.bounds + area.rect"| SW["RecordingShadeWindow (prewarm / show)"]
  SW -->|"status level + resizable:false + Spaces (Bug 1, 2 & 4)"| RS["RecordingShade renderer (top: rect.y)"]
```

The capture math itself (`cropForSize` in `apps/kaipu-record/src/renderer/src/features/recording/area-crop.ts` and `config.sourceRect` in `apps/kaipu-record/native/encoded-capture/main.swift`) is sound **if and only if** `area.rect` is in true `display.bounds`-relative DIP. All observed misalignment originates in the Electron/AppKit window geometry boundary before and after selection confirmation.

---

## 3. Root-Cause Matrix

| #   | Root Cause                                                                                                                                                                                                                                   | Code Location                                                                                            | Observed Symptom                                                                                                                                                   | Issue Doc                                                                                               |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------- |
| 1   | Renderers assume `windowOrigin === display.bounds` and never read `window.getBounds()`                                                                                                                                                       | `recording-shade.tsx:80-95`, `frame-box.tsx:134-145`, `overlay-query.ts:108-115`                         | Any OS menu-bar or Space clamp shifts the border and/or recorded crop silently                                                                                     | [01 — Window Origin Offset Contract](./01-window-origin-offset-contract/)                               |
| 2   | `RecordingShadeWindow` runs at macOS level `"status"` (`25`), below the menu bar, while requesting `display.bounds`                                                                                                                          | `recording-shade-window.ts:97, 186`, `floating-window-policy.test.ts:120`                                | Shade window is pushed down by menu-bar height (`~37–38 pt` notched MacBook, `~25 pt` 27") and shortened in height; whole-display border starts under menu bar     | [02 — Recording Shade Window Level & Z-Order](./02-recording-shade-window-level-and-z-order/)           |
| 3   | `RecordingShadeWindow.prewarm()` creates one `resizable: false` panel on `getPrimaryDisplay().bounds`, then reuses it via `setBounds()` across monitors                                                                                      | `recording-shade-window.ts:60-63, 96-97, 166`                                                            | Moving from MacBook to 27" monitor locks or distorts window height/width across different sizes and `scaleFactor`                                                  | [03 — Recording Shade Multi-Display Lifecycle](./03-recording-shade-multi-display-lifecycle/)           |
| 4   | `CaptureOverlayWindows.createOverlay()` constructs the panel at `alwaysOnTop: true` (`floating`) before calling `setAlwaysOnTop(true, "screen-saver")` and never calls `setBounds()` after; spares bake `&bounds=` and `&work=` into the URL | `capture-overlay-windows.ts:269-282, 765-792, 837-868`                                                   | Selection overlay itself can be born clamped to `workArea`, offsetting `FrameBox` coordinates before recording even starts; spares retain stale work-area geometry | [04 — Capture Overlay Bounds & Spare Invalidation](./04-capture-overlay-bounds-and-spare-invalidation/) |
| 5   | `RecordingShadeWindow` calls `setVisibleOnAllWorkspaces(true, ...)` only once while hidden in `prewarm()`, never toggles it on show/hide, and ignores OS moves/resizes across Spaces; unit test mocks do not simulate AppKit clamping        | `recording-shade-window.ts:187-190`, `recording-shade-window.test.ts`, `capture-overlay-windows.test.ts` | Switching Spaces (`Control + Left/Right`) leaves the shade detached or stuck with the previous Space's height; CI tests miss every AppKit constraint               | [05 — macOS Spaces Lifecycle & Regression Harness](./05-macos-spaces-lifecycle-and-regression-harness/) |

---

## 4. Ordered Implementation Plan & Dependencies

Each issue is scoped as a single, self-contained PR that leaves `main` green and builds cleanly on the previous issue:

```mermaid
flowchart TD
  I1["01: Actual-Bounds Window Origin Offset Contract"] --> I2["02: RecordingShade Window Level & Z-Order"]
  I1 --> I4["04: CaptureOverlay Post-Elevation Bounds & Live State"]
  I2 --> I3["03: RecordingShade Multi-Display Lifecycle"]
  I3 --> I5["05: macOS Spaces Lifecycle & AppKit Clamp Test Harness"]
  I4 --> I5
```

| Order | Issue Document                                                                                          | Primary Target Layer                                         | Risk                                                    |
| ----- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ | ------------------------------------------------------- |
| 1     | [01 — Window Origin Offset Contract](./01-window-origin-offset-contract/)                               | Shared geometry + IPC + Renderers                            | Low (pure additive contract, defense-in-depth)          |
| 2     | [02 — Recording Shade Window Level & Z-Order](./02-recording-shade-window-level-and-z-order/)           | Main process (`RecordingShadeWindow`) + policy tests         | Medium (macOS z-order with control bar & camera bubble) |
| 3     | [03 — Recording Shade Multi-Display Lifecycle](./03-recording-shade-multi-display-lifecycle/)           | Main process (`RecordingShadeWindow` + `RecordingHub`)       | Medium (cross-monitor DPI & resize behavior)            |
| 4     | [04 — Capture Overlay Bounds & Spare Invalidation](./04-capture-overlay-bounds-and-spare-invalidation/) | Main + Renderer (`CaptureOverlayWindows` + `CaptureOverlay`) | Medium (shared screenshot & record overlay)             |
| 5     | [05 — macOS Spaces Lifecycle & Regression Harness](./05-macos-spaces-lifecycle-and-regression-harness/) | Main (`RecordingShadeWindow`) + Unit Tests + QA matrix       | Low–Medium (Space transitions & verification)           |

---

## 5. Architectural Invariants & ADR Alignment

All five issues preserve existing architectural decisions without weakening them:

- **ADR 0029 (`0029-floating-windows-never-change-the-activation-policy`):** Every macOS floating window (`CaptureOverlayWindows`, `RecordingShadeWindow`, `ControlBarWindow`, `CameraBubbleWindow`) remains `type: "panel"` and always passes `skipTransformProcessType: true` to `setVisibleOnAllWorkspaces`. Kaipu never drops from the Dock or `Cmd+Tab`.
- **ADR 0030 (`0030-recording-target-and-area-crop-in-the-compositor`):** `RecordingArea.rect` remains in **display-relative DIP** with origin `(0, 0)` at `display.bounds.(x, y)`. Window-local offsets are strictly a presentation/input boundary concern and never leak into persisted `recordingArea`, `screenshotFrame`, cursor sidecars, or encoder arguments.
- **ADR 0056 (`0056-the-capture-widget-docks-to-the-work-area-not-to-the-selection`):** The capture widget continues docking to `display.workArea`, now refreshed dynamically per pick rather than frozen in a prewarmed spare URL.
- **Content protection & click-through:** `RecordingShadeWindow` remains `setContentProtection(true)`, `setIgnoreMouseEvents(true)`, and `focusable: false`. Note that content protection also causes macOS system screenshots (`Cmd+Shift+4`) to omit the shade window by design; verification of visual shade alignment therefore relies on both automated AppKit-clamp unit tests and on-screen visual inspection (or a dev-only debug toggle documented in Issue 05).

---

## 6. Cross-Platform Behavior

| Platform    | Impact of Issues 01–05                                                                                                                                                                                             |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **macOS**   | Fixes menu-bar vertical shift, bottom height clipping, MacBook ↔ 27" monitor resize distortion, selection overlay offset, and `Control + Left/Right` Space drift.                                                  |
| **Windows** | `windowOriginOffset` resolves to `{ x: 0, y: 0 }` when bounds match `display.bounds` (no behavior change), while protecting against taskbar/mixed-DPI clamps; `raiseFloating()` z-order preservation stays intact. |
| **Linux**   | Whole-display border remains gated by `canExcludeWindowFromCapture`; area shade benefits from actual-bounds offset if a compositor/WM clamps frameless windows around top panels.                                  |
