---
title: "04: Capture Overlay Post-Elevation Bounds & Live Spare Geometry"
description: Re-assert display bounds after elevating CaptureOverlayWindows to screen-saver and pass live display/work-area geometry in OverlayState instead of freezing it in spare URLs.
sidebar:
  order: 4
---

# Issue 04: Capture Overlay Post-Elevation Bounds & Live Spare Geometry

## 1. Problem Statement

The alignment problem does not start solely inside `RecordingShadeWindow` — `CaptureOverlayWindows` (`apps/kaipu-record/src/main/screenshots/capture-overlay-windows.ts`) has two geometry defects of its own that corrupt coordinates _before_ recording even begins:

### Defect A: Constructor clamping before `"screen-saver"` elevation (`lines 765–792`)

```ts
const window = this.deps.createWindow({
  ...display.bounds,
  ...(darwin ? { type: "panel" } : {}),
  show: false,
  frame: false,
  resizable: false,
  movable: false,
  alwaysOnTop: true, // <-- creates NSPanel at NSFloatingWindowLevel (below menu bar)
  ...
});
// Above full-screen apps on macOS and above the taskbar on Windows.
window.setAlwaysOnTop(true, "screen-saver");
```

1. During `createWindow(...)`, Electron constructs the macOS `NSPanel` at `NSFloatingWindowLevel` (`3`) because `alwaysOnTop: true` defaults to `"floating"`.
2. At `NSFloatingWindowLevel`, AppKit's `constrainFrameRect(_:to:)` can push the window's initial frame down to `y = workArea.y` and shrink `height` to `workArea.height`.
3. Line 792 then promotes the window to `"screen-saver"` (`1000`), **but `CaptureOverlayWindows` never calls `window.setBounds(display.bounds)` afterward** — neither in `createOverlay()` nor in `reveal()` (`lines 837–868`)!
4. Worse, the `OverlayWindow` interface (`lines 50–84`) does not even declare `setBounds` or `getBounds`, so the overlay manager has **zero visibility** into where macOS actually placed the selection window.

When this happens, every pixel the user selects in `FrameBox` is shifted vertically by `workArea.y` — corrupting not only the subsequent `RecordingShade` placement, **but also the recorded video crop** (`area-crop.ts` / `main.swift --source-rect`) and screenshot capture crop!

### Defect B: Stale `&bounds=` / `&work=` frozen in prewarmed spare URLs (`lines 269–282, 470–480`)

`overlaySpareQuery()` bakes `display.bounds` and `display.workArea` into the spare window's initial URL query string:

```ts
`&bounds=${rectParam(display.bounds)}&work=${rectParam(display.workArea)}`
```

Spares are created hidden on whatever Space is active when the app starts or after a previous pick ends. When the user later switches Spaces (`Control + Left/Right`, e.g., to or from a full-screen Space where the menu bar auto-hides or `workArea` changes), `pick()` checks `spares.key === this.spareQueries(displays).join("|")`. Even when `display.bounds` matches, AppKit may have retained clamped bounds on the hidden `NSPanel` from the previous Space, and `reveal()` never re-asserts `window.setBounds(display.bounds)` before showing the spare.

---

## 2. Architectural Goal

Ensure every `CaptureOverlayWindows` panel covers its display's exact `display.bounds` **after** elevation to `"screen-saver"` and **on every `reveal()`**, while sending live `bounds`, `work`, and measured `windowOffset` in `OverlayState` so reused spares never operate on stale URL-baked geometry.

---

## 3. Detailed Design

### 3.1 Extend `OverlayWindow` and `OverlayEntry`

In `apps/kaipu-record/src/main/screenshots/capture-overlay-windows.ts`:

1. Add bounds accessors to `OverlayWindow` (`lines 50–84`):
   ```ts
   export interface OverlayWindow {
     // ...existing members...
     setBounds(bounds: Rectangle): void;
     getBounds(): Rectangle;
     setResizable?(resizable: boolean): void;
   }
   ```
2. Store the target `bounds` and `workArea` on `OverlayEntry` (updated whenever a spare is reused in `pick()` for the fresh `displays` snapshot):
   ```ts
   type OverlayEntry = {
     window: OverlayWindow;
     displayId: number;
     bounds: Rectangle;
     workArea: Rectangle;
     ready: boolean;
     protected: boolean;
   };
   ```

### 3.2 Re-Assert Bounds After Elevation and on Every `reveal()`

Add a focused helper `syncBounds(entry: OverlayEntry): void`:

```ts
private syncBounds(entry: OverlayEntry): void {
  const { window, bounds } = entry;
  if (window.isDestroyed()) return;
  if (this.deps.platform === "darwin" && window.setResizable) {
    window.setResizable(true);
    window.setBounds(bounds);
    window.setResizable(false);
  } else {
    window.setBounds(bounds);
  }
}
```

Call `syncBounds(entry)` at two exact lifecycle points:

1. **In `createOverlay()` (`line 792`), immediately _after_ `window.setAlwaysOnTop(true, "screen-saver")`:**
   - Clears any `NSFloatingWindowLevel` menu-bar clamp that AppKit applied during `new BrowserWindow(...)`.
2. **In `reveal()` (`line 841`), immediately _after_ `this.setSpaceBehavior(window, true)` and _before_ `this.sendState(entry)`:**
   - Re-asserts full `display.bounds` on the **active** Space (regular or full-screen) right before the window appears.
   - Then `sendState(entry)` reads `window.getBounds()` and computes the exact `windowOriginOffset(actual, entry.bounds)` (Issue 01).
   - Also check `window.getBounds()` **once more** right after `window.show()` / `window.showInactive()` (`lines 855–860`): if macOS adjusted the frame during order-in (as AppKit can do on Space activation), immediately re-send `sendState(entry)` with the updated `windowOffset` so the renderer corrects itself on the very first frame.

### 3.3 Carry Live `bounds` and `work` in `OverlayState`

Extend `OverlayState` (`apps/kaipu-record/src/shared/types/screenshot-capture.ts:258`):

```ts
export interface OverlayState {
  // ...existing fields...
  /** Live display bounds in global DIP for this overlay's display (overrides URL query when present). */
  bounds?: CaptureRect;
  /** Live display work area in global DIP (e.g. menu bar / dock changes across Spaces). */
  work?: CaptureRect;
  /** Actual window origin minus `display.bounds` origin, in DIP (Issue 01). */
  windowOffset?: { x: number; y: number };
}
```

In `CaptureOverlay` (`apps/kaipu-record/src/renderer/src/features/screenshots/overlay/capture-overlay.tsx`):

- Derive `effectiveQuery` via `useMemo` by overlaying `state.bounds` and `state.work` (when present) on top of the parsed URL `query`:
  ```ts
  const effectiveQuery = useMemo(
    () => ({
      ...query,
      bounds: state.bounds ?? query.bounds,
      work: state.work ?? query.work,
    }),
    [query, state.bounds, state.work],
  );
  ```
- Pass `effectiveQuery` and `state.windowOffset ?? ZERO_WINDOW_OFFSET` to `FrameBox`, `WindowPicker`, and `ScreenCard`.
- In `CaptureOverlayWindows.pick()` (`lines 470–473`): when reusing spares, refresh `entry.bounds` and `entry.workArea` from the live `displays` array; key spare reuse only on display identity + `bounds` + `scaleFactor` (not `workArea`), because `workArea` now arrives live in `OverlayState`!
  - **Bonus win:** switching between a normal Space and a full-screen Space (which only changes `workArea`, not `bounds` or `scaleFactor`) no longer forces a cold overlay reload while still docking the capture widget cleanly to the live work area (ADR 0056).

---

## 4. Rejected Alternatives

| Alternative                                                         | Why Rejected                                                                                                                                                                                                                                                                                                             |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Remove `alwaysOnTop: true` from `createWindow()` options completely | Helpful on macOS, but on Windows/Linux Electron tests and window creation may depend on initial always-on-top flags; explicitly calling `syncBounds()` **after** `setAlwaysOnTop(true, "screen-saver")` and in `reveal()` solves both fresh creation AND spare reuse across Spaces.                                      |
| Destroy overlay spares on every Space switch                        | macOS does not emit a reliable Electron `screen` event for desktop Space switches (`Control + Left/Right`), so main cannot know a spare went stale until `pick()` runs. Re-asserting bounds + sending live `work`/`windowOffset` in `reveal()` works reliably with zero Space-event dependence and zero latency penalty. |

---

## 5. Files to Change

| File                                                                                  | Change                                                                                                                                                                                                                                                    |
| ------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/kaipu-record/src/shared/types/screenshot-capture.ts`                            | Add optional `bounds`, `work`, `windowOffset` to `OverlayState`                                                                                                                                                                                           |
| `apps/kaipu-record/src/main/screenshots/capture-overlay-windows.ts`                   | Extend `OverlayWindow` with `setBounds`/`getBounds`/`setResizable`; add `syncBounds()` after `setAlwaysOnTop` and in `reveal()`; re-check `getBounds()` after `show`/`showInactive`; send per-entry `bounds`, `work`, and `windowOffset` in `sendState()` |
| `apps/kaipu-record/src/renderer/src/features/screenshots/overlay/capture-overlay.tsx` | Merge live `state.bounds` / `state.work` into `effectiveQuery` and thread `windowOffset` down                                                                                                                                                             |
| `apps/kaipu-record/src/main/screenshots/capture-overlay-windows.test.ts`              | Update `FakeWindow` mock with `setBounds`/`getBounds`/`setResizable`; add ordering & clamping tests                                                                                                                                                       |
| `apps/kaipu-record/src/main/screenshots/capture-overlay-burst.test.ts`                | Update `FakeWindow` mock with `setBounds`/`getBounds`                                                                                                                                                                                                     |

---

## 6. Verification & Test Plan

- **Automated unit tests (`capture-overlay-windows.test.ts`):**
  1. Verify `setBounds(display.bounds)` is called **after** `setAlwaysOnTop(true, "screen-saver")` in `createOverlay()`.
  2. Verify `reveal()` calls `setSpaceBehavior(window, true)` → `syncBounds(entry)` → `sendState(entry)` → `show()`/`showInactive()`.
  3. Simulate AppKit pushing `getBounds().y` down by `+38` during `show()`: verify a corrective `sendState(entry)` is emitted with `windowOffset: { x: 0, y: 38 }`.
  4. Verify reused spares receive updated `work` in `OverlayState` when `display.workArea` changed between picks.
- **Manual macOS QA:**
  - Open the recording Frame overlay on a regular Space and align `FrameBox` tightly to a static rectangular box on screen (e.g., an input box border).
  - Verify both the **recorded video frames** (exported/played back in Kaipu Library) AND the **visual recording border** frame the exact top and bottom edges of that static box with zero vertical shift.
  - Repeat after switching to another Space (`Control + Left/Right`) and over a full-screen browser window.
