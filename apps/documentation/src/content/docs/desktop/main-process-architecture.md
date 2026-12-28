---
title: Main Process Architecture
description: How the kaipu-record main process starts, which windows it owns, how close and quit are guarded, and the shutdown sequence with a deadline.
lastVerified: 2026-12-28
paths:
  - apps/kaipu-record/src/main/index.ts
  - apps/kaipu-record/src/main/shutdown.ts
  - apps/kaipu-record/src/main/app-shutdown.ts
  - apps/kaipu-record/src/main/window-close-policy.ts
  - apps/kaipu-record/src/main/window-close-flush.ts
  - apps/kaipu-record/src/main/window-chrome.ts
  - apps/kaipu-record/src/main/capture-panel-window.ts
  - apps/kaipu-record/src/main/tray.ts
  - apps/kaipu-record/src/main/app-identity.ts
  - apps/kaipu-record/src/main/deep-link-router.ts
---

## What it does

The main process owns everything that touches the operating system: windows, tray or menu bar icon,
global shortcuts, permissions, the recording writer, the vault on disk, accounts and updates. Only one
copy runs: a second launch brings it forward, or only notifies during a recording. Quitting always
ends the process.

## How it works

`src/main/index.ts` only orchestrates; each subsystem registers its own handlers.

1. **Before ready:** the XWayland relaunch ([Linux](/desktop/linux-xwayland-and-portal-capture/)), the
   dev identity (own name and `userData`), the single-instance lock, the `kaipu://` deep-link router,
   the `kaipu-media://` scheme and the shutdown registry.
2. **On ready:** workspaces first, then settings, auth and the admin-mode decision, then the IPC
   handlers (recording, shortcuts, vault, cloud, transcription, screenshots, permissions), the media
   protocol, stranded-take recovery, and only then the main window, capture panel and tray.
3. **After the window shows:** hidden windows are pre-loaded (the panel first, the capture overlay and
   recording shade 3 s later) and every holder of resources registers a disposer.
4. **Extra windows** load the same renderer with a different query
   ([renderer architecture](/desktop/renderer-architecture/)).

### Close and quit

A close or quit during a recording asks the user to confirm, then stops it (5 s limit, then a forced
reset); an export is guarded the same way (2 s). A quit, or a close that will really close the window,
then has the editors save pending edits (`window:close-flush`). On Windows a close only hides to the
tray. `window-all-closed` quits on Linux only; macOS keeps the menu bar app.

### Shutdown

1. Everything the process opens or schedules registers a named `dispose` with `appShutdown`: the
   recording hub, the capture overlay, toast, ready card, panel and the pre-load timer.
2. After the guards pass, `before-quit` releases shortcuts, tray, transcription, text recognition,
   drag copies and analytics, then calls `appShutdown.begin()`.
3. `begin()` disposes newest first (the hub last) and arms a 5 s deadline. A participant that throws
   is logged and the rest still run.
4. If the process is still alive at the deadline it logs `[shutdown] deadline` with every open window
   and exits, honouring a pending relaunch.

A second copy that lost the single-instance lock skips this sequence.

## Contracts

- **`registerMediaScheme()` runs before `app.whenReady`**, or the scheme is not streamable.
- **`initWorkspaces()` runs before any window:** the preload reads the workspace stamp synchronously.
- **Admin mode is decided once, before any window** ([admin mode](/features/admin-mode/)).
- **Messages to the renderer go through `sendToRenderer`,** which queues until the shell sends
  `app:ready`; sending on `did-finish-load` would race its listeners.
- **Anything new that holds a window, timer or native handle registers a disposer.** A participant
  registered after `begin()` is disposed at once, and a window created then is destroyed.

## Decisions

- **One shutdown registry disposes newest first, and the deadline is the net:** Electron's generic
  close hung end-to-end quits while windows were still pre-loading, and the registry names what the
  app holds open. _Rejected:_ only a deadline (every such quit takes 5 s); only cancelling the pre-load
  timers (a hung renderer or hook still wedges). _Reopen when:_ a release candidate or a user log
  reaches the deadline, or Electron adds its own forced quit.
- **Auxiliary windows are `destroy()`ed, not closed:** they hold no unsaved state, and `close()` waits
  on a `beforeunload` answer a hung renderer never gives. Only the main window closes normally, where
  the guards live. _Rejected:_ `close()` everywhere. _Reopen when:_ an auxiliary window owns unsaved
  work.
- **A deadline exit fails the end-to-end run:** `e2e/helpers/launch.ts` looks for the marker, because a
  quit that needed the net is a defect. _Rejected:_ a harness that kills a slow quit, which hides it.
  _Reopen when:_ a release candidate reaches the deadline.
- **Deep links go through Kaipu's own router, and the auth plugin's `setupMain` is never wired:** it
  takes a second single-instance lock and its handler focuses the window mid-recording; a test fails
  if it appears ([browser sign-in](/features/desktop-browser-sign-in/)). _Rejected:_ the plugin's
  setup. _Reopen when:_ the plugin can register without a lock or a focus handler.

## Gotchas

- **Main-window access goes through `showMainWindow()`:** the window can be closed (`null`).
- **Main-process `onSettingsChanged` and `onSettingsKeysChanged` cannot be unsubscribed:** subscribers
  must live as long as the process.
- **The capture panel hides on `blur`:** a native dialog or dropdown opened from it closes it. On macOS
  it joins all Spaces only while open ([floating windows](/desktop/overlay-and-shade-windows/)).
- **The tray must stay referenced,** or garbage collection removes the icon.
- **A dead renderer resets the recorder and ends the export;** nothing waits for its answer.
- **Keep the `[shutdown] deadline` stderr line:** the exit otherwise looks clean to the test harness.
