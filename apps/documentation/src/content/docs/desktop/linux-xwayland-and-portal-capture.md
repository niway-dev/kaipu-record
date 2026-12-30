---
title: Linux display server and portal capture
description: How the packaged Linux app runs under XWayland on a Wayland session, how screenshots take their pixels from the desktop portal, and what recording cannot do on Linux.
lastVerified: 2026-12-11
paths:
  - apps/kaipu-record/src/main/index.ts
  - apps/kaipu-record/src/main/linux-display-server.ts
  - apps/kaipu-record/src/main/relaunch.ts
  - apps/kaipu-record/src/main/screenshots/linux-portal-screenshot.ts
  - apps/kaipu-record/src/main/screenshots/screenshot-capture.ts
  - apps/kaipu-record/src/main/recording/area-geometry.ts
  - apps/kaipu-record/src/main/recording/click-hook.ts
  - apps/kaipu-record/src/shared/types/screenshot-capture.ts
---

## What it does

On a Wayland desktop (GNOME is the tested one), the packaged app restarts itself once so it runs
under XWayland. That keeps the control bar and the camera bubble where Kaipu puts them and above
other windows. Screenshots work through the same overlay as on Windows; only the source of the
pixels differs. The first screenshot on a machine shows GNOME's "Allow screenshots?" dialog, and
later ones are silent. Status, packaging and the validation checklist live in
[Linux desktop support](/backlog/linux-desktop/).

## How it works

1. A packaged build checks `shouldForceXWayland` at the top of `main/index.ts`, before any window
   and before the single-instance lock. It is true on Linux, in a Wayland session
   (`XDG_SESSION_TYPE` or `WAYLAND_DISPLAY`), with no `--ozone-platform` switch and without
   `KAIPU_NATIVE_WAYLAND=1`. The switch is read from `process.argv`, not `app.commandLine`,
   because Electron adds its own auto-detected switch to the latter.
2. When it applies, the app starts itself again with `--ozone-platform=x11` and exits. It does so
   through `startAppAgain` (`main/relaunch.ts`), as every restart does: inside a packaged AppImage
   (`APPIMAGE` set) it spawns the `.AppImage` detached, otherwise (or if that does not start) it
   uses `app.relaunch`. Dev runs are not relaunched: pass `-- --ozone-platform=x11` to the dev command.
3. Linux builds its screenshot provider as the Windows one (`WindowsProvider`) with
   `linuxWindowsDeps`. The overlay picks the display and rectangle, hides, and Kaipu crops the
   display image. The rest of the flow is in
   [Screenshot capture flow](/features/screenshot-capture-flow/).
4. Window sources are always an empty list, so window mode stays off (`WINDOW_MODE_ENABLED` is
   false everywhere).
5. On X11, display sources come from `desktopCapturer`, as on Windows.
6. On a Wayland session, `grabDesktopViaPortal` starts `busctl --user monitor --json=short`
   first, waits for its `Hello`, and then runs `gdbus call` on the Screenshot portal with
   `interactive` false and a handle token. The monitor finds the matching `Response`.
7. The portal writes a PNG into the user's Pictures folder. Kaipu reads it and deletes it. If the
   answer arrives after the timeout, the file is still deleted.
8. `desktopImageToSources` splits the whole-desktop image into one source per display, taking the
   scale from the image, so the shared crop path runs unchanged.
9. A user who cancels or denies the portal ends the capture as cancelled (no sources). A missing
   `gdbus`, `busctl` or portal, a read failure, a 30 s timeout (`PORTAL_TIMEOUT_MS`) or an empty
   decode logs a warning and falls back to `desktopCapturer`.

## Modes & flags

| Switch                    | Effect                                                           |
| ------------------------- | ---------------------------------------------------------------- |
| `KAIPU_NATIVE_WAYLAND=1`  | Keeps native Wayland: no relaunch.                               |
| `--ozone-platform=<x>`    | An explicit choice from the user: no relaunch.                   |
| `-- --ozone-platform=x11` | The way to get XWayland in a dev run, which is never relaunched. |

## Contracts

- Recording on Linux takes the legacy path: `canExcludeWindowFromCapture` is false, so the camera
  bubble is recorded into the screen video with no separate webcam file, and no window can be
  hidden from a recording. Electron's content protection is macOS and Windows only, and a
  PipeWire screen cast records the compositor output.
- The click hook (`uiohook-napi`) counts as available on Linux and needs no permission. Under
  XWayland it and the global shortcuts only see input aimed at X11 windows.
- Text recognition and transcription are unavailable on Linux: text recognition has macOS and
  Windows backends, and transcription runs on macOS arm64 only.
- Tests: `linux-display-server.test.ts`, `linux-portal-screenshot.test.ts` and
  `linux-screenshot-deps.test.ts`.

## Decisions

- **Run under XWayland on a Wayland session:** native Wayland lets no app place a window or keep
  it on top, which breaks the control bar and the camera bubble, which are the product. Chromium
  picks its display backend before `main` runs, so `appendSwitch` is too late (tested: child
  processes kept `--ozone-platform=wayland`), hence the relaunch. Inside an AppImage the runtime
  takes `app.relaunch`'s child down when the parent exits, hence the detached spawn. _Rejected:_
  native Wayland with portals for everything (no portal places a window or keeps it on top);
  `linux.executableArgs` (it only changes the `.desktop` entry, not an AppImage started from a
  file manager or a terminal). _Reopen when:_ GNOME or Electron can place a window and keep it on
  top on native Wayland; XWayland is no longer installed by default on the targeted desktops; or
  users report shortcuts or the click hook failing often enough to outweigh the floating windows.
- **Screenshots reuse the Windows backend:** our overlay picks, Kaipu crops, and only the pixel
  source differs. On Wayland that source is the Screenshot portal with `interactive` false, which
  asks once and is silent after. _Rejected:_ `desktopCapturer` on Wayland (GNOME's ScreenCast
  picker opens on every screenshot, on top of our own overlay: two pickers for one capture).
  Native screenshot capture on macOS and Windows stays as in
  [native screenshot capture where the OS has it](/features/screenshot-capture-flow/).
- **Two system CLIs, no new dependency:** `gdbus call` makes the request and `busctl monitor`
  hears the answer, because the portal sends `Response` as a unicast signal that a plain
  subscriber such as `gdbus monitor` never receives (checked on GNOME 51). _Rejected:_ `dbus-next`
  (one connection could do both, but it is a runtime dependency for a single call). _Reopen
  when:_ `busctl` turns out to be missing on a target desktop.
- **A denied portal ends the capture, a missing one falls back:** a user who says no gets no
  second picker; a machine without the portal still captures through `desktopCapturer`.

## Gotchas

- The capture flow has not been exercised by a person yet; the to-validate boxes in the
  [Linux desktop backlog doc](/backlog/linux-desktop/) are unchecked.
- The first screenshot waits on GNOME's permission dialog for up to 30 s, then falls back to
  `desktopCapturer`, which opens the ScreenCast picker.
- Every packaged launch on Wayland pays one extra process start before the first window.
- Fractional scaling under XWayland may make Electron's display scale and the portal image
  disagree. The crop takes its scale from the image, but this is unchecked on a scaled display.
- A shortcut or a click aimed at a native Wayland app may not reach Kaipu. The GlobalShortcuts
  portal would fix shortcuts, but only on native Wayland, which this setup gives up (Not built).
