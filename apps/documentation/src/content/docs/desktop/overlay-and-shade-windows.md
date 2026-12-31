---
title: Overlay and recording shade windows
description: The window rules of the recording shade and capture overlay (stacking, placement, display changes, Spaces, activation policy) that code comments point to.
lastVerified: 2026-12-28
paths:
  - apps/kaipu-record/src/main/recording/recording-shade-window.ts
  - apps/kaipu-record/src/main/recording/test-utils/fake-macos-panel.ts
  - apps/kaipu-record/src/main/recording/floating-window-policy.test.ts
  - apps/kaipu-record/src/main/screenshots/capture-overlay-windows.ts
  - apps/kaipu-record/src/main/infrastructure/settings-store.ts
  - apps/kaipu-record/src/renderer/src/features/screenshots/overlay
---

## What it does

Two full-display windows draw over the desktop. The **recording shade** shows the countdown and, during a take, a pink border around a display, or a dim fill and border around an area. The **capture overlay** is the area and window picker for screenshots and recordings.

## How it works

- **Shade:** one click-through, content-protected, unfocusable window, prewarmed hidden and reused. A window source gets none; where content protection cannot exclude it, a whole display gets no border.
- **Overlay:** one window per display, loaded ahead as spares. When one answers, all are hidden; the spares are rebuilt when displays change. Only the focused display's window takes focus; main handles Esc.
- Most rules below are macOS facts, checked by unit tests against a fake window and not on hardware in CI.

## Decisions

### Shade stacking level

On macOS the shade sits at `screen-saver` with relative level `-1`, one step under the control bar and camera bubble. _Rejected:_ `status`, which AppKit clamps below the menu bar. Windows ignores relative levels and orders by show time, so the hub raises the bar and bubble in `onShown`.

### Placing the frame follows the raise

A panel starts at floating level, where AppKit clamps it below the menu bar, so the level is raised before `setBounds`. A locked (`resizable: false`) panel keeps its old size on another display, so `resizable` opens only around `setBounds` (macOS). The shade measures where the window really is and sends that offset to the renderer.

### A scale change recreates the window

A window is never moved across backing scale factors; it is created again on the target display, and so is one whose size the OS refused. _Rejected:_ `setBounds` on the existing panel, which can keep the old height or scale with no event to tell you.

### Space membership

The shade joins every Space in `show`, before placing its frame, and leaves on hide. It does not join at prewarm, or it would come up on the last Space it was shown on. The overlay joins on reveal and leaves on hide (staying joined leaves the menu bar black over full screen).

- **A floating window never transforms the process.** Every always-on-top window that joins full-screen Spaces is a macOS panel and passes `skipTransformProcessType`; without it Electron runs `app.dock.hide()` and drops Kaipu from Cmd+Tab. _Rejected:_ a plain window with the flag, which cannot sit over another app's full-screen Space. _Reopen when:_ a panel with the flag stops floating over full screen.
- **One setter owns the activation policy and checks AppKit before skipping.** It skips only when its cache and `app.dock.isVisible()` agree. _Rejected:_ applying on every call (`dock.show()` hides and re-shows every window); trusting the cache alone (a drop stays permanent); an activate or timer watchdog. _Reopen when:_ `isVisible()` stops reflecting the real policy.
- **Recording start and stop, camera toggle and settings changes re-assert the policy** (`applyDockPolicy`, `forceRegularPolicy`). Tests mock the probe and the setter together.

## Gotchas

### `onShown` outlives the pending show

The shade keeps the callback until `hide()`: a display change re-runs `show`, which on Windows raises the shade above the bar and bubble, and only that callback raises them again.

### The width check keeps a small tolerance

`fitsDisplay` accepts a menu-bar clamp (height shrinks as `y` moves) and a width off by 2 px. It guards against DIP rounding at 125% or 150% on Windows, never confirmed on hardware; without it each `show` could destroy and reload the window.

### Drift restore guards

A Space switch can move or resize the shade mid-take. It listens to `moved` and `resize` (macOS does not emit `resized` for programmatic changes) and restores its display, with three guards, each pinned by a test:

- `syncingBounds` ignores events raised by its own `setBounds`.
- The same drift restored less than a second ago is not chased again.
- At most 2 restores per second, which stops a clamp that lands on a later tick.

### What FakeMacOSPanel models

The test double models the AppKit frame rules a `setBounds` spy hides: the work-area clamp below `pop-up-menu` level, a locked window moving but keeping its size, and Space switches reporting `moved` and `resize` (never `resized`), with a deferred-clamp option. Check a notched Mac with an external monitor by hand.

### State overrides the URL's work area

A spare overlay loads with the work area of the Space it was loaded on. The pick's work area arrives as state and wins; the renderer keys on the four numbers, so each broadcast does not re-render the overlay.

### The spare key leaves out the work area

The reuse key is built from the spare queries without `work`, so a Space switch does not throw away good windows. A reused pick writes the current work area onto each entry.

### Overlay bounds are asked again when shown

macOS can clamp or move an overlay panel after creation, so `syncBounds` sets the display bounds at creation and again at reveal, opening the size lock around them. Other platforms skip it.
