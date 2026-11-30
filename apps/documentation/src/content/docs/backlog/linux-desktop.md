---
title: Linux desktop support
description: Run the desktop app on a Linux Wayland desktop with screenshots and floating windows working, built locally as an AppImage.
---

# Linux desktop support

> **Status: 🟢 Ready to validate.** Built and launched on Fedora 45, GNOME 51 (Wayland). A person has
> not yet taken a screenshot or recorded with it. Decision: [ADR 0068](/architecture/decisions/0068-linux-runs-under-xwayland-and-captures-through-the-portal/).

## What works, and how

| Area                                                           | On Linux (Wayland session)                                                                                                                                                                                                                                                                                                                  |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Floating windows (control bar, camera bubble, toast, overlays) | The packaged app relaunches itself under XWayland, so it can place them and keep them on top.                                                                                                                                                                                                                                               |
| Screenshots: Screen, Frame                                     | Our overlay picks; pixels come from the `Screenshot` portal. GNOME asks once to allow it.                                                                                                                                                                                                                                                   |
| Recording                                                      | Chromium capture through the ScreenCast portal; GNOME shows its picker per recording.                                                                                                                                                                                                                                                       |
| Global shortcuts                                               | Work while an X11 window has focus. With a native Wayland app focused they may not reach Kaipu.                                                                                                                                                                                                                                             |
| Auto-zoom on clicks                                            | On: the click hook runs without a permission. Under XWayland it sees clicks on X11 windows only, so clicks on native Wayland apps (Firefox, Files) are missed. The cursor position may also go stale over those apps (not checked).                                                                                                         |
| Widgets in the recording                                       | Content protection does not exist on Linux, so the legacy path applies, as on Windows before 10 2004: the camera bubble is recorded into the screen video (no separate webcam file, no restyle on export), a whole display gets no pink border, and the control bar shows in a whole-display recording. Record an area to keep the bar out. |
| Window mode                                                    | Off (off everywhere today; Wayland cannot list other apps' windows).                                                                                                                                                                                                                                                                        |
| Text recognition, transcription                                | Unavailable: Apple-only engines.                                                                                                                                                                                                                                                                                                            |
| Auto-update                                                    | None: there is no `latest-linux.yml` channel (Linux is not a release target, ADR 0023).                                                                                                                                                                                                                                                     |

## Build and install locally

On Fedora the native click hook needs a C++ compiler and the X11 headers:

```bash
sudo dnf install gcc-c++ libX11-devel libXtst-devel libXt-devel libxkbcommon-x11-devel \
  libxkbfile-devel libXinerama-devel libXrandr-devel
bun install && bun run rebuild:native
cd apps/kaipu-record
bunx electron-vite build && bunx electron-builder --linux AppImage
```

The result is `apps/kaipu-record/dist/kaipu-record-<version>.AppImage`. `KAIPU_NATIVE_WAYLAND=1` keeps
native Wayland, to compare. In dev, `bun run dev -- --ozone-platform=x11` gives the same backend as the
packaged app.

## To validate

- [ ] First screenshot shows GNOME's permission dialog; after allowing, later screenshots are silent.
- [ ] Screen and Frame crops match the picked area on one display and on two.
- [ ] Control bar and camera bubble sit where Kaipu puts them and stay above other windows.
- [ ] A recording starts through GNOME's picker and the file plays back.
- [ ] Shortcuts: note which work with a native Wayland app (for example Firefox) focused.
- [ ] Record with the camera on: the face appears once, inside the video, where the bubble was.
- [ ] Auto-zoom: click inside an X11 window and inside Firefox; note which clicks became zooms.
