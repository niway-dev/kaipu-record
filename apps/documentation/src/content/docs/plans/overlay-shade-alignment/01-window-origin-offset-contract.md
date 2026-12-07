---
title: "01: Actual-Bounds Window Origin Offset Contract"
description: Stop assuming window-local (0,0) equals display.bounds (0,0) by introducing a pure actual-bounds offset contract across CaptureOverlay and RecordingShade.
sidebar:
  order: 1
---

# Issue 01: Actual-Bounds Window Origin Offset Contract

## 1. Problem Statement

Both overlay renderers currently hardcode the assumption that a frameless `BrowserWindow` created with `display.bounds` actually sits at `(display.bounds.x, display.bounds.y)` in screen space:

- **Selection overlay (`CaptureOverlay` / `FrameBox`):**
  - `apps/kaipu-record/src/renderer/src/features/screenshots/overlay/overlay-query.ts:16-18`:
    > `The window covers bounds, so window-local (0,0) is bounds.x, bounds.y.`
  - `apps/kaipu-record/src/renderer/src/features/screenshots/overlay/frame-box.tsx:134-135, 145`: `FrameBox` reads `event.clientX` / `event.clientY` directly as display-relative DIP and computes `workAreaInWindow(query)` by subtracting `query.bounds` instead of the window's real origin.
- **Recording shade (`RecordingShade`):**
  - `apps/kaipu-record/src/renderer/src/features/recording-shade/recording-shade.tsx:80-95`: paints `.area` at `{ left: rect.x, top: rect.y }` and `.border` at `{ left: rect.x - 5, top: rect.y - 5 }`, directly using display-relative `rect` as CSS viewport coordinates.

Whenever the OS clamps a window's frame — most commonly macOS `NSWindow.constrainFrameRect(_:to:)` pushing `y` down by the menu-bar height (`+37/38 pt` on notched MacBooks, `+25 pt` on external monitors) — the window's actual origin is `(display.bounds.x + dx, display.bounds.y + dy)` with `dy > 0`.

This produces two compounding errors:

1. **In `RecordingShade`:** painting `top: rect.y` inside a window that starts at `y = +38` places the visible border at screen coordinate `rect.y + 38` — shifted downward by the menu-bar height and clipped if `rect.y + rect.height` extends past the shortened viewport height.
2. **In `FrameBox`:** pointer events at physical screen coordinate `screenY` arrive as `clientY = screenY - (display.bounds.y + dy)`. Treating `clientY` as display-relative DIP records `rect.y = screenY - display.bounds.y - dy`, which silently shifts both the saved `recordingArea` and the actual video crop (`area-crop.ts` / `main.swift --source-rect`) upward by `dy`!

Even after Issues 02–04 eliminate the macOS clamps in the common path, relying on an unchecked OS assumption is fragile across macOS versions, notch geometries, Stage Manager, external monitors, and Linux/Windows panels.

---

## 2. Architectural Goal

Make **display-relative DIP (`display.bounds` origin)** the single canonical coordinate space in main, IPC, settings, cursor sidecars, and encoders (preserving ADR 0030), while introducing an explicit, OS-measured **`windowOrigin`** (or **`windowOffset`**) at the window-renderer boundary so every renderer translates accurately between **window-local CSS pixels** and **display-relative DIP**.

---

## 3. Detailed Design

### 3.1 Pure Shared Geometry Helper

Add a small, pure module (or extend `apps/kaipu-record/src/shared/capture-geometry.ts`) with zero Electron imports:

```ts
export interface WindowOriginOffset {
  /** actualWindowBounds.x - displayBounds.x, in DIP. Zero when unclamped. */
  x: number;
  /** actualWindowBounds.y - displayBounds.y, in DIP. Positive when pushed down below menu bar. */
  y: number;
}

export const ZERO_WINDOW_OFFSET: WindowOriginOffset = { x: 0, y: 0 };

/**
 * Difference between where the OS actually placed the overlay/shade window and the
 * display's origin (`display.bounds`). Finite-guarded so a malformed mock falls back to 0.
 */
export function windowOriginOffset(
  actualWindowBounds: Pick<Rectangle, "x" | "y">,
  displayBounds: Pick<Rectangle, "x" | "y">,
): WindowOriginOffset {
  const x = actualWindowBounds.x - displayBounds.x;
  const y = actualWindowBounds.y - displayBounds.y;
  return {
    x: Number.isFinite(x) ? x : 0,
    y: Number.isFinite(y) ? y : 0,
  };
}

/** Convert display-relative DIP rect → window-local CSS rect for painting. */
export function displayRectToWindowLocal(
  rect: Rectangle,
  offset: WindowOriginOffset,
): Rectangle {
  return {
    x: rect.x - offset.x,
    y: rect.y - offset.y,
    width: rect.width,
    height: rect.height,
  };
}

/** Convert window-local pointer point (clientX, clientY) → display-relative DIP point. */
export function windowPointToDisplay(
  point: { x: number; y: number },
  offset: WindowOriginOffset,
): { x: number; y: number } {
  return {
    x: point.x + offset.x,
    y: point.y + offset.y,
  };
}
```

### 3.2 IPC Contract Updates

Extend both main → renderer state payloads with an optional `windowOffset?: WindowOriginOffset` (optional so existing unit tests and older fixtures continue defaulting to `{ x: 0, y: 0 }` without breaking):

1. **`RecordingShadeView`** (`apps/kaipu-record/src/shared/types/ipc.ts:931-933`):
   ```ts
   export type RecordingShadeView = RecordingShadeState & {
     rect?: CaptureRect | null;
     /**
      * Actual shade window origin minus `display.bounds` origin, in DIP.
      * Absent means `{ x: 0, y: 0 }`. Keeps painted coordinates pinned to the screen
      * even when the OS constrains the window below a menu bar or panel.
      */
     windowOffset?: { x: number; y: number };
   };
   ```
2. **`OverlayState`** (`apps/kaipu-record/src/shared/types/screenshot-capture.ts:258`):
   ```ts
   export interface OverlayState {
     // ...existing fields...
     /**
      * Actual overlay window origin minus `display.bounds` origin, in DIP,
      * measured from `window.getBounds()` when main reveals the window.
      */
     windowOffset?: { x: number; y: number };
   }
   ```

### 3.3 Main Process Measurement

- **`RecordingShadeWindow`** (`apps/kaipu-record/src/main/recording/recording-shade-window.ts`):
  - Track the current `displayBounds: ShadeDisplay["bounds"] | null`.
  - In `send(window)` (and immediately after `setBounds(display.bounds)` / `showInactive()`), compute:
    ```ts
    const actual = window.getBounds();
    const windowOffset = this.displayBounds
      ? windowOriginOffset(actual, this.displayBounds)
      : ZERO_WINDOW_OFFSET;
    ```
  - Include `windowOffset` in `RecordingShadeView`.
- **`CaptureOverlayWindows`** (`apps/kaipu-record/src/main/screenshots/capture-overlay-windows.ts`):
  - Add `getBounds(): Rectangle` and `setBounds(bounds: Rectangle): void` to the `OverlayWindow` interface (`lines 50-84`).
  - Store each entry's `displayBounds: Rectangle` alongside `displayId`.
  - In `sendState(entry)` (note: `sendState` becomes per-entry rather than identical across displays, because each display's overlay window can have its own OS offset!), measure `windowOriginOffset(entry.window.getBounds(), entry.displayBounds)` and attach it to `OverlayState`.

### 3.4 Renderer Translation

- **`RecordingShade`** (`apps/kaipu-record/src/renderer/src/features/recording-shade/recording-shade.tsx`):
  - Store `offset` state alongside `rect` (updated whenever `view.windowOffset !== undefined`, reset to `ZERO_WINDOW_OFFSET` on `idle`).
  - Compute `localRect = rect ? displayRectToWindowLocal(rect, offset) : null`.
  - Pass `localRect` to:
    - `<CountdownOverlay region={localRect} ... />`
    - `.area` style: `{ left: localRect.x, top: localRect.y, width: localRect.width, height: localRect.height }`
    - `.border` style: `{ left: localRect.x - 5, top: localRect.y - 5, width: localRect.width + 10, height: localRect.height + 10 }`
    - `data-tag-inside={localRect.y < TAG_ROOM_DIP}` (must check window-local `y`, not display-relative `y`, so the REC tag flips inside whenever the border approaches the top of the actual window viewport!).
- **`CaptureOverlay` & `FrameBox`** (`apps/kaipu-record/src/renderer/src/features/screenshots/overlay/`):
  - Keep `FrameBox`'s internal `frame` state in **canonical display-relative DIP** so `onConfirm`, `onSettled`, `remembered`, `clampFrameToDisplay`, and `fitRatio` require zero semantic changes.
  - At the DOM boundary only:
    - Convert pointer coordinates `(event.clientX, event.clientY)` via `windowPointToDisplay(..., offset)` before computing drag/draw/resize deltas.
    - Convert `frame` via `displayRectToWindowLocal(frame, offset)` when applying CSS `left`/`top` styles to the rendered frame box and handle overlays.
    - Convert `workAreaInWindow(query)` by subtracting `offset` (i.e. `work.x - (bounds.x + offset.x)`, `work.y - (bounds.y + offset.y)`) when positioning the docked capture widget (ADR 0056) and window highlights (`WindowPicker`).

---

## 4. Files to Change

| File                                                                                  | Change                                                                                                                    |
| ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `apps/kaipu-record/src/shared/capture-geometry.ts`                                    | Add `WindowOriginOffset`, `windowOriginOffset`, `displayRectToWindowLocal`, `windowPointToDisplay`                        |
| `apps/kaipu-record/src/shared/capture-geometry.test.ts`                               | Unit tests for zero offset, positive Y menu-bar clamp, negative multi-monitor `display.bounds.x/y`, and non-finite guards |
| `apps/kaipu-record/src/shared/types/ipc.ts`                                           | Add optional `windowOffset` to `RecordingShadeView`                                                                       |
| `apps/kaipu-record/src/shared/types/screenshot-capture.ts`                            | Add optional `windowOffset` to `OverlayState`                                                                             |
| `apps/kaipu-record/src/main/recording/recording-shade-window.ts`                      | Read `window.getBounds()`, compute and include `windowOffset` in `send()`                                                 |
| `apps/kaipu-record/src/renderer/src/features/recording-shade/recording-shade.tsx`     | Translate `rect` to `localRect` via `displayRectToWindowLocal`; update `data-tag-inside` check                            |
| `apps/kaipu-record/src/main/screenshots/capture-overlay-windows.ts`                   | Extend `OverlayWindow` with `getBounds()`; send per-window `windowOffset` in `sendState()`                                |
| `apps/kaipu-record/src/renderer/src/features/screenshots/overlay/capture-overlay.tsx` | Pass `windowOffset` from `OverlayState` down to `FrameBox` and `WindowPicker`                                             |
| `apps/kaipu-record/src/renderer/src/features/screenshots/overlay/frame-box.tsx`       | Translate pointer input (`windowPointToDisplay`) and CSS output (`displayRectToWindowLocal`)                              |
| `apps/kaipu-record/src/renderer/src/features/screenshots/overlay/window-picker.tsx`   | Apply `displayRectToWindowLocal` to highlighted `ListedWindow.rect`                                                       |

---

## 5. Edge Cases & Invariants

1. **Negative display origins (secondary monitor to the left or above primary):**
   - If `display.bounds = { x: -2560, y: 0, width: 2560, height: 1440 }` and macOS places the window at `{ x: -2560, y: 25, width: 2560, height: 1415 }`, then `windowOriginOffset` is `{ x: 0, y: 25 }` — cleanly invariant to display placement in global desktop space.
2. **Selection touching the menu bar when clamped:**
   - If `rect.y = 10` and `offset.y = 38`, then `localRect.y = -28`. Because `localRect.y < TAG_ROOM_DIP`, `data-tag-inside` flips to `true` and the REC tag remains visible inside the clamped viewport instead of disappearing off-screen.
3. **Whole-display border (`rect === null`):**
   - `.displayBorder` uses `inset: 0`, which still hugs the actual window edges. Eliminating the menu-bar clamp for whole-display recording is solved directly in [Issue 02](./02-recording-shade-window-level-and-z-order/).
4. **Backward compatibility:**
   - Because `windowOffset` is optional and defaults to `{ x: 0, y: 0 }`, all existing renderer tests continue passing without needing boilerplate mocks.

---

## 6. Verification & Test Plan

- **Unit tests (`capture-geometry.test.ts`):**
  - Round-trip property: `displayRectToWindowLocal` + `windowPointToDisplay` preserve exact DIP coordinates for positive/negative `display.bounds` and arbitrary `{ x, y }` offsets.
- **Renderer tests (`recording-shade.test.tsx`, `frame-box.test.tsx`):**
  - Given `rect = { x: 200, y: 150, width: 800, height: 400 }` and `windowOffset = { x: 0, y: 38 }`, assert `.area` renders at `top: 112px` and `.border` renders at `top: 107px` (matching screen `y = 150`!).
  - Given `windowOffset = { x: 0, y: 38 }`, dragging in `FrameBox` from `clientY = 112` to `clientY = 312` emits `onConfirm` with `rect.y = 150, height = 200` (true display-relative DIP!).
  - Verify `data-tag-inside="true"` triggers when `rect.y - offset.y < 30`.
- **Main tests (`recording-shade-window.test.ts`, `capture-overlay-windows.test.ts`):**
  - Fake `window.getBounds()` returning `{ x: display.bounds.x, y: display.bounds.y + 38, ... }` and assert `windowOffset: { x: 0, y: 38 }` is sent over IPC.
