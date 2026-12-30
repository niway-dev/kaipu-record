---
title: Linux desktop support
description: Run the desktop app on a Linux Wayland desktop with screenshots and floating windows working, and ship it as an AppImage, .deb and .rpm from the desktop release workflow.
---

# Linux desktop support

> **Status: 🟡 In progress.** `desktop-v0.20.0` shipped the x64 packages and the website links them.
> In that release **no recording is saved and no export with sound finishes**: Electron on Linux has no
> AAC encoder, and the recorder insisted on a hardware H.264 encoder. Fixed after that tag (see
> [Recording pipeline](/desktop/recording-pipeline/#why-mediabunny-and-not-ffmpeg)); people get it with the next desktop release. A person has not yet recorded with it
> on a Wayland desktop. Decisions: [Linux XWayland and portal capture](/desktop/linux-xwayland-and-portal-capture/)
> for how it runs, [Decisions](#decisions) below for how it ships.

## What works, and how

| Area                                                           | On Linux (Wayland session)                                                                                                                                                                                                                                                                                                                  |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Floating windows (control bar, camera bubble, toast, overlays) | The packaged app relaunches itself under XWayland, so it can place them and keep them on top.                                                                                                                                                                                                                                               |
| Screenshots: Screen, Frame                                     | Our overlay picks; pixels come from the `Screenshot` portal. GNOME asks once to allow it.                                                                                                                                                                                                                                                   |
| Recording                                                      | Chromium capture through the ScreenCast portal; GNOME shows its picker per recording. AAC is encoded in software; H.264 too on a machine without a hardware encoder.                                                                                                                                                                        |
| Global shortcuts                                               | Work while an X11 window has focus. With a native Wayland app focused they may not reach Kaipu.                                                                                                                                                                                                                                             |
| Auto-zoom on clicks                                            | On: the click hook runs without a permission. Under XWayland it sees clicks on X11 windows only, so clicks on native Wayland apps (Firefox, Files) are missed. The cursor position may also go stale over those apps (not checked).                                                                                                         |
| Widgets in the recording                                       | Content protection does not exist on Linux, so the legacy path applies, as on Windows before 10 2004: the camera bubble is recorded into the screen video (no separate webcam file, no restyle on export), a whole display gets no pink border, and the control bar shows in a whole-display recording. Record an area to keep the bar out. |
| Window mode                                                    | Off (off everywhere today; Wayland cannot list other apps' windows).                                                                                                                                                                                                                                                                        |
| Text recognition                                               | Unavailable: no engine for Linux.                                                                                                                                                                                                                                                                                                           |
| Transcription                                                  | On x64, with the engine and model downloaded from Settings ([Local transcription](/desktop/local-transcription/)). Not on ARM.                                                                                                                                                                                                              |
| Auto-update                                                    | `latest-linux.yml` on the same R2 feed. The AppImage updates itself, including on quit. A `.deb` or `.rpm` downloads in the background and installs from the "Restart" button only: installing needs root, so closing the last window never raises a password prompt.                                                                       |

## Build and install locally

On Fedora the native click hook needs a C++ compiler and the X11 headers:

```bash
sudo dnf install gcc-c++ libX11-devel libXtst-devel libXt-devel libxkbcommon-x11-devel \
  libxkbfile-devel libXinerama-devel libXrandr-devel
bun install && bun run rebuild:native
cd apps/kaipu-record
bunx electron-vite build && bunx electron-builder --linux AppImage
```

The result is `apps/kaipu-record/dist/kaipu-record-<version>-x86_64.AppImage`. `KAIPU_NATIVE_WAYLAND=1` keeps
native Wayland, to compare. In dev, `bun run dev -- --ozone-platform=x11` gives the same backend as the
packaged app.

Building the `.deb` or `.rpm` locally also needs `libxcrypt-compat` on Fedora (`sudo dnf install
libxcrypt-compat`): electron-builder's bundled `fpm` is a Ruby build that loads `libcrypt.so.1`, which
Fedora no longer ships, and without it packaging stops with `ruby: error while loading shared
libraries: libcrypt.so.1`. The AppImage target does not use `fpm` and builds without it.

## Release builds

`Release Desktop` (`release-desktop.yml`) builds Linux in a `build-linux` job on `ubuntu-22.04`, next to
macOS and Windows, and `publish` waits for all three:

| Artifact                             | Where it goes                                                                                |
| ------------------------------------ | -------------------------------------------------------------------------------------------- |
| `kaipu-record-<v>-x86_64.AppImage`   | R2 `updates/`, `download/<v>/kaipu-x86_64.AppImage`, `download/latest/kaipu-x86_64.AppImage` |
| `kaipu-record-<v>-amd64.deb`         | R2 `updates/`, `download/<v>/kaipu-amd64.deb`, `download/latest/kaipu-amd64.deb`             |
| `kaipu-record-<v>-x86_64.rpm`        | R2 `updates/`, `download/<v>/kaipu-x86_64.rpm`, `download/latest/kaipu-x86_64.rpm`           |
| `latest-linux.yml` (lists all three) | R2 `updates/`                                                                                |
| All four                             | The draft GitHub Release                                                                     |

The job rebuilds the patched `uiohook-napi` and checks its stamp before packaging, then reads
`resources/package-type` out of each finished package (`deb` in the `.deb`, `rpm` in the `.rpm`, none
in the AppImage) and the click hook's `libXt` and `libXrandr` dependencies out of the `.deb` and `.rpm`.
`bun run check-workflows` fails when any `build-*` job drops the rebuild or the stamp check.

**Package type.** While it builds the `.deb` and the `.rpm`, electron-builder writes
`resources/package-type` into the `linux-unpacked` directory that all three targets share, and
electron-updater reads that file to pick its updater (the `.deb` and `.rpm` updaters run `dpkg` and
`dnf` through `pkexec` or `sudo`). That is why `AppImage` is first in `linux.target`: built first, it
carries no file and keeps the unprivileged AppImage updater. A wrong value is invisible in CI and shows
up on a user's machine as an update that fails or asks for a root password, so the job reads the file
out of each package. The dependency checks are anchored because the default lists already contain
`libxtst6` and `libXtst`, which a substring match for `libxt6` or `libXt` would count.

**If `build-linux` fails on a tag** (an apt mirror or a tool download that timed out), `publish` does not
run and nothing reaches R2 or the Release. Re-run the failed job from the Actions tab: the macOS and
Windows artifacts are kept for three days, so only Linux is rebuilt. Do not delete the tag.

## Website downloads

The website links the x86_64 builds from the stable `download/latest/` paths (`downloadUrls` in
`apps/web-hono/src/lib/download.ts`): `kaipu-x86_64.AppImage`, `kaipu-amd64.deb` and `kaipu-x86_64.rpm`.
Each click is tracked as `linux-appimage`, `linux-deb` or `linux-rpm`.

- **OS detection** (`detectDesktopOs`): `"linux"` only for desktop Linux whose user agent says x86_64.
  Android and other mobile browsers, ChromeOS (`CrOS`), `aarch64`, `arm`, `i686` and other
  architectures, and touch screens (more than one touch point) stay `"other"`, so nobody is featured an
  installer that will not run. Known gap: Chrome's reduced user agent says `x86_64` on every Linux
  architecture, so Chrome on ARM Linux is still featured the x86_64 build. The desktop sign-in
  banner then reads "Kaipu Record for Linux is waiting".
- **Where it shows:** the dashboard's `GetStarted` card features the AppImage on Linux, with the same `chmod`
  and FUSE note, and lists the `.deb`, `.rpm`, Mac and Windows downloads as links; on every other OS it adds a Linux link. The home
  hero has a `Linux (beta)` button, and the closing section has `Linux (AppImage)`, a `.deb` and `.rpm`
  row, and a note: `chmod +x`, `libfuse2t64` on Ubuntu 24.04, and a nudge toward the native packages for
  the app-menu entry and `kaipu://` sign-in. All copy exists in `en` and `es`.
- **Not linked:** the sticky CTA, the top nav and the roadmap's platform columns stay Mac and Windows.

## Decisions

- **Ship x64 `AppImage`, `.deb` and `.rpm` from one Ubuntu job, and drop `snap`.** The AppImage runs
  anywhere; the native packages register `kaipu://` and the menu entry the way Ubuntu and Fedora
  expect. Rejected: `snap` (its sandbox breaks XWayland, the desktop portals and the global mouse hook)
  and AppImage alone (no desktop integration). Reopen when Linux `arm64` demand appears or Flatpak
  distribution is prioritized.
- **Build on `ubuntu-22.04`, not `ubuntu-latest`.** Its glibc 2.35 sits just above the 2.34 floor
  `uiohook-napi`'s prebuild asks for, and every supported Ubuntu, Debian, Fedora and Arch is newer.
  Rejected: `ubuntu-latest` (a needlessly newer floor). Reopen when GitHub retires the `ubuntu-22.04`
  image.
- **Name files `${name}-${version}-${arch}.${ext}` and declare the X11 libraries ourselves.** The arch
  after the version keeps the R2 prune pattern `*-<version>-*` working and keeps `latest-linux.yml`
  out of it. `deb.depends` and `rpm.depends` are electron-builder's defaults plus `libXt` and
  `libXrandr`, which the click hook links and the defaults leave out. Rejected: the default depends (the
  click hook then fails to load on a minimal install, with no visible error). Reopen when
  electron-builder adds those two to its defaults or `uiohook-napi` is dropped.
- **Upload all three formats to the R2 feed, and turn quit-time install off for `.deb` and `.rpm`.**
  electron-builder indexes the three in one `latest-linux.yml`, and electron-updater picks the updater
  from `resources/package-type`. Rejected: keeping quit-time install (it would raise a `pkexec` prompt
  whenever the last window closes). Reopen when a native APT or DNF repository replaces electron-updater
  for `.deb` and `.rpm`.
- **Merge the website's Linux links only after R2 serves them.** `release-web.yml` deploys on any
  `web-v*` tag, so a Linux link merged before the first `desktop-v*` tag that carries `build-linux` would
  ship three 404 buttons with the next unrelated web release. The gate is `curl -fsI
  https://updates.kaipu.app/download/latest/<file>` returning 200 for all three downloads. Rejected: one
  combined PR for the packaging and the links, and gating only the deploy (the links would still sit on
  `main`). Reopen when an automated R2 asset check gates `release-web.yml`.
- **Keep the macOS E2E as the release gate; check Linux through the CI build, a `workflow_dispatch` run
  from `main` and the manual list below.** It mirrors Windows ([Release pipeline](/deployment/release-pipeline/)) and avoids Wayland and portal
  plumbing in CI until Linux users justify it. Rejected: a Linux E2E lane now. Reopen when Linux
  exceeds 20% of active installs or ships two Linux-only regressions.

## To validate

- [ ] First screenshot shows GNOME's permission dialog; after allowing, later screenshots are silent.
- [ ] Screen and Frame crops match the picked area on one display and on two.
- [ ] Control bar and camera bubble sit where Kaipu puts them and stay above other windows.
- [ ] A recording starts through GNOME's picker and the file plays back.
- [ ] Shortcuts: note which work with a native Wayland app (for example Firefox) focused.
- [ ] Record with the camera on: the face appears once, inside the video, where the bubble was.
- [ ] Auto-zoom: click inside an X11 window and inside Firefox; note which clicks became zooms.

On the website:

- [x] `curl -fsI https://updates.kaipu.app/download/latest/<file>` returns 200 for `kaipu-x86_64.AppImage`,
      `kaipu-amd64.deb` and `kaipu-x86_64.rpm` (2026-12-29).
- [ ] On a Linux x86_64 browser the dashboard features the AppImage; on a phone, a Chromebook and
      Firefox on an ARM Linux machine it shows every download equally.

Before a `desktop-v*` tag that changes packaging, run `Release Desktop` by hand from `main` (`workflow_dispatch`; the
`production` environment only allows `main` and release tags) and download the `desktop-linux` artifact.
It builds all three platforms and touches neither R2 nor the Release. Then, on Ubuntu 22.04, Ubuntu 24.04
and Fedora (each format that applies):

- [ ] Launches cleanly: the AppImage needs `libfuse2t64` on Ubuntu 24.04; the `.deb` on Ubuntu 24.04 runs
      under the AppArmor profile electron-builder ships; the `.rpm` on Fedora.
- [ ] The XWayland relaunch works on a Wayland session.
- [ ] `xprop WM_CLASS` matches the `.desktop` entry, so the dock groups the windows under one icon. If it
      reports `Kaipu Record`, set `linux.desktop.entry.StartupWMClass` to match.
- [ ] `kaipu://` browser sign-in returns to the app from the `.deb` and `.rpm`; the paste-code fallback
      works from the AppImage.
- [ ] The click hook loads without a missing `libXt` or `libXrandr` and records clicks.
- [ ] Update from the previous version: the AppImage updates; the `.deb` and `.rpm` do **not** ask for root
      when the window closes, and update from "Restart".
- [ ] Tray icon on Fedora GNOME (it needs the AppIndicator extension; note if it is absent).
