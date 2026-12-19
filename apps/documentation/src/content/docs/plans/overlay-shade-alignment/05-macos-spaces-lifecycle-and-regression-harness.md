---
title: "05: macOS Spaces Lifecycle & AppKit-Clamp Regression Harness"
description: Fix RecordingShadeWindow Space membership across Control + Left/Right transitions, self-heal OS window moves/resizes while recording, and add an AppKit-clamp test harness plus QA verification matrix.
sidebar:
  order: 5
---

# Issue 05: macOS Spaces Lifecycle & AppKit-Clamp Regression Harness

## 1. Problem Statement

Even after fixing window level (Issue 02), cross-display resizing (Issue 03), and overlay bounds (Issue 04), two structural gaps remain:

### Gap A: `RecordingShadeWindow` Space membership & drift across `Control + Left/Right`

Compare how `CaptureOverlayWindows` vs `RecordingShadeWindow` manages macOS Spaces:

- **`CaptureOverlayWindows`** (`apps/kaipu-record/src/main/screenshots/capture-overlay-windows.ts:841, 616, 724, 871-877`):
  - Explicitly calls `setSpaceBehavior(window, true)` on every `reveal()` right before `show()`/`showInactive()`, and `setSpaceBehavior(window, false)` on every `hide()`/`endPick()`.
- **`RecordingShadeWindow`** (`apps/kaipu-record/src/main/recording/recording-shade-window.ts:187-190`):
  - Calls `setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true })` **only once** inside `ensureWindow()` — while the window is still hidden during `prewarm()` on whichever Space was active at app launch.
  - Never toggles `setVisibleOnAllWorkspaces` in `present()` or `hide()`.
  - Never listens for `window.on("moved")` or `window.on("resized")` while visible.

When the user switches desktops with `Control + Left/Right` (between regular desktop Spaces or into/out of a full-screen app Space):

1. A hidden `NSPanel` that joined all Spaces at `prewarm()` time without re-asserting Space behavior on `present()` can stay bound to the Space where it was last shown or fail to re-evaluate frame constraints cleanly on the new Space.
2. If the user switches Spaces **mid-recording** (e.g., from a regular desktop with a fixed menu bar to a full-screen Space where the menu bar auto-hides, or vice versa), macOS AppKit can asynchronously adjust the `NSPanel`'s frame (`moved` / `resized`). Because `RecordingShadeWindow` never observes `moved`/`resized` events, its renderer keeps painting with stale origin/size assumptions — causing the visible pink border to shift or change height mid-take.

### Gap B: Unit test mocks hide AppKit behavior

In `recording-shade-window.test.ts`, `floating-window-policy.test.ts`, and `capture-overlay-windows.test.ts`, `FakeWindow.setBounds` is a pure spy that does not simulate macOS constraints (`constrainFrameRect`, non-resizable cross-display lock, or post-`show` frame adjustment). Every single one of the four root causes shipped with 100% passing unit tests because the test doubles assumed ideal, unclamped OS geometry.

---

## 2. Architectural Goal

1. Bring `RecordingShadeWindow`'s Space lifecycle into full parity with `CaptureOverlayWindows` (while strictly preserving ADR 0029's `skipTransformProcessType: true` guarantee).
2. Make `RecordingShadeWindow` self-healing if macOS ever moves or resizes the shade during a Space switch (`Control + Left/Right`) while a take is active.
3. Add a reusable **AppKit-clamp test harness** in Vitest and a crisp **manual macOS verification matrix** so these geometry regressions cannot silently return.

---

## 3. Detailed Design

### 3.1 Parity Space Behavior in `RecordingShadeWindow`

Add a `setSpaceBehavior(window: BrowserWindow, open: boolean)` helper mirroring `CaptureOverlayWindows`:

```ts
private setSpaceBehavior(window: BrowserWindow, open: boolean): void {
  if (process.platform !== "darwin" || window.isDestroyed()) return;
  window.setVisibleOnAllWorkspaces(open, {
    visibleOnFullScreen: open,
    skipTransformProcessType: true,
  });
}
```

Lifecycle sequence:

```mermaid
sequenceDiagram
  participant Hub as RecordingHub
  participant Shade as RecordingShadeWindow
  participant OS as macOS AppKit
  participant UI as RecordingShade Renderer

  Note over Shade: prewarm() — hidden, NOT joined to all Spaces yet
  Hub->>Shade: show(display, rect, onShown, state)
  Shade->>OS: setSpaceBehavior(window, true)
  Shade->>OS: applyDisplayBounds(window, display.bounds)
  Shade->>OS: getBounds() -> compute windowOffset
  Shade->>UI: send({ ...state, rect, windowOffset })
  Shade->>OS: showInactive()
  Shade->>OS: getBounds() -> if offset changed, resend windowOffset
  Hub->>Shade: hide()
  Shade->>OS: window.hide()
  Shade->>OS: setSpaceBehavior(window, false)
  Shade->>UI: send({ phase: "idle", rect: null, windowOffset: {0,0} })
```

Key invariant (ADR 0029):

- `setVisibleOnAllWorkspaces` **always** passes `{ visibleOnFullScreen: open, skipTransformProcessType: true }` — never omitting `skipTransformProcessType`, so toggling Space membership on show/hide never drops Kaipu from the Dock or `Cmd+Tab`.
- Update `floating-window-policy.test.ts` to verify that calling `show()` invokes `setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true })` and calling `hide()` invokes `setVisibleOnAllWorkspaces(false, { visibleOnFullScreen: false, skipTransformProcessType: true })`.

### 3.2 Self-Healing `moved` / `resized` Listener While Visible

Attach guarded listeners inside `ensureWindow()` (`apps/kaipu-record/src/main/recording/recording-shade-window.ts`):

```ts
private syncingBounds = false;
private lastSentOffset: WindowOriginOffset = ZERO_WINDOW_OFFSET;

const onOsGeometryChange = (): void => {
  if (this.syncingBounds || !this.visible || !this.ready || !this.displayBounds) return;
  if (this.window !== window || window.isDestroyed()) return;
  const actual = window.getBounds();
  // 1. If OS drifted the window away from displayBounds, try once to restore it.
  if (
    actual.x !== this.displayBounds.x ||
    actual.y !== this.displayBounds.y ||
    actual.width !== this.displayBounds.width ||
    actual.height !== this.displayBounds.height
  ) {
    this.syncingBounds = true;
    try {
      this.applyDisplayBounds(window, this.displayBounds);
    } finally {
      this.syncingBounds = false;
    }
  }
  // 2. Measure whatever OS finally settled on and notify renderer if offset changed.
  const settled = window.getBounds();
  const nextOffset = windowOriginOffset(settled, this.displayBounds);
  if (nextOffset.x !== this.lastSentOffset.x || nextOffset.y !== this.lastSentOffset.y) {
    this.lastSentOffset = nextOffset;
    this.send(window);
  }
};

window.on("moved", onOsGeometryChange);
window.on("resized", onOsGeometryChange);
```

Loop-safety proof:

- `syncingBounds = true` prevents re-entrant loops if `applyDisplayBounds()` synchronously emits `moved`/`resized`.
- Add a per-show restoration budget (e.g., max 2 programmatic restore attempts per second or track `lastAttemptedBounds` against `settled`): if macOS persistently rejects `y = 0` and snaps back to `y = 38` asynchronously on a later tick, the guard recognizes `settled` is unchanged and **stops retrying** — leaving `lastSentOffset = { x: 0, y: 38 }` active so the renderer paints at the exact right screen pixels with **zero flicker and zero CPU churn**.

### 3.3 Reusable AppKit-Clamp Test Double (`FakeMacOSPanel`)

Create a focused test helper (e.g., `apps/kaipu-record/src/main/recording/test-utils/fake-macos-panel.ts`, test-only) that models the exact AppKit behaviors that caused these bugs:

1. **Menu-bar clamp rule:** When `level` is below `"pop-up-menu"` (e.g. `"floating"` or `"status"`), `setBounds(req)` clamps `y = Math.max(req.y, workArea.y)` and `height = Math.min(req.height, workArea.y + workArea.height - y)`.
2. **Non-resizable size lock rule:** When `resizable === false`, `setBounds(req)` moves `(x, y)` but keeps the old `(width, height)`!
3. **Space switch simulation:** Helper `panel.simulateSpaceSwitch(newWorkArea)` emits `"moved"` and `"resized"` with constrained bounds when the panel is visible.

Run both `RecordingShadeWindow` and `CaptureOverlayWindows` through `FakeMacOSPanel` in Vitest to prove end-to-end (main + pure renderer projection):

- `screenY_of_painted_border === selected_display_relative_rect.y`
- `painted_border_height === selected_display_relative_rect.height`
- Holds across:
  - Notched MacBook (`workArea.y = 38`)
  - External 27" monitor (`bounds.x = 1512`, `workArea.y = 25`, `2560×1440`, `scaleFactor = 1` and `2`)
  - `Control + Left/Right` Space switch (regular ↔ full-screen Space)
  - Persistent AppKit clamp fallback (verifying zero infinite resize loops)

### 3.4 Manual macOS QA Verification Matrix

Before closing the full 5-issue series, verify on real macOS hardware (MacBook built-in notched display + external 27" monitor):

| #   | Scenario                                                 | What to Check                                                                               | Pass Criteria                                                                                                             |
| --- | -------------------------------------------------------- | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| 1   | MacBook built-in — Static box Area recording             | Draw `FrameBox` tightly around a static UI card (e.g. GitHub input box), press Record       | Visual pink border stays locked to all 4 edges (0 px shift in Y or height); recorded video matches exact 4 edges          |
| 2   | MacBook built-in — Whole-display recording               | Select Screen mode on built-in display, press Record                                        | Pink 3 px border frames the full display (not pushed below menu bar); control bar & camera bubble stay un-dimmed above it |
| 3   | External 27" monitor — Area recording after MacBook take | Record on MacBook, stop, then open overlay & record on 27" monitor                          | Border width, height, and vertical alignment match `FrameBox` pixel-for-pixel (no MacBook height stuck on 27")            |
| 4   | Return to MacBook after 27" take                         | Stop 27" take, immediately record an area on MacBook                                        | Border returns to exact MacBook dimensions & alignment                                                                    |
| 5   | Other Desktop Space (`Control + Left/Right`)             | Switch to Space 2 via `Control + Right`, open overlay, align to static box, start recording | Overlay and recording shade align identically to Space 1; Dock / `Cmd+Tab` keep Kaipu visible (ADR 0029)                  |
| 6   | Full-screen App Space (`Control + Left/Right`)           | Switch to a full-screen browser Space, open overlay, start area & whole-display recording   | Both selection box and recording border appear over the full-screen app with zero height jump                             |
| 7   | Mid-recording Space switch                               | Start recording on Space 1, press `Control + Right` and back                                | Shade follows without height drift or flickering loop                                                                     |

_(Reminder for QA: because `RecordingShadeWindow` uses `setContentProtection(true)`, macOS system screenshots `Cmd+Shift+4` intentionally omit the shade window. Verify visual border alignment directly on screen or with a phone photo, and verify encoded crop alignment by playing back the saved video in Kaipu Library.)_

---

## 4. Files to Change

| File                                                                     | Change                                                                                                                                               |
| ------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/kaipu-record/src/main/recording/recording-shade-window.ts`         | Add `setSpaceBehavior(window, open)` called in `present()` (`true`) and `hide()` (`false`); add loop-guarded `moved`/`resized` self-healing listener |
| `apps/kaipu-record/src/main/recording/test-utils/fake-macos-panel.ts`    | New test-only AppKit `constrainFrameRect` + non-resizable lock + Space-switch simulator                                                              |
| `apps/kaipu-record/src/main/recording/recording-shade-window.test.ts`    | Add Space lifecycle, `moved`/`resized` self-healing, loop-guard, and `FakeMacOSPanel` alignment tests                                                |
| `apps/kaipu-record/src/main/recording/floating-window-policy.test.ts`    | Verify `setVisibleOnAllWorkspaces(true, ...)` on `show()` and `(false, ...)` on `hide()` with `skipTransformProcessType: true`                       |
| `apps/kaipu-record/src/main/screenshots/capture-overlay-windows.test.ts` | Add `FakeMacOSPanel` clamping tests verifying `FrameBox` receives exact `windowOffset` and zero coordinate drift                                     |
