---
title: Platform parity (macOS, Windows and Linux)
description: One row per desktop capability, with what each platform runs and how far it has been verified.
lastVerified: 2026-12-29
paths:
  - apps/kaipu-record/src/main
  - apps/kaipu-record/src/renderer/src/features/shortcuts
  - apps/kaipu-record/src/shared/shortcut-defaults.ts
  - apps/kaipu-record/electron-builder.yml
  - .github/workflows/release-desktop.yml
  - .github/workflows/text-recognition-windows.yml
  - .github/workflows/transcription-windows.yml
---

## What it does

This page says what the desktop app does on macOS, Windows and Linux, and how far each branched path has been checked. It is not a roadmap: unstarted work is `pending`.

## How it works

The status column describes Windows and Linux against macOS:

| Status       | Meaning                                                               |
| ------------ | --------------------------------------------------------------------- |
| `1:1`        | Same code, no platform branch; what macOS verifies covers the others. |
| `own path`   | A platform branch that has been run on that platform's hardware.      |
| `unverified` | A platform branch never run on that platform's hardware.              |
| `pending`    | Not done on Windows or Linux.                                         |

Hardware QA evidence is recorded on [Windows beta](/backlog/windows-beta/) (decision 10 of the [Windows release design](/specs/2026-10-15-windows-release-design/)) and [Linux desktop](/backlog/linux-desktop/). Until a pass is recorded there, no branched row is `own path`.

## Contracts

**Every PR that adds or changes a `process.platform` branch, or a renderer `isWindowsHost()` or accelerator split, updates this table in the same PR.**

| Capability                 | macOS                                    | Windows                                 | Linux                                                      | Status       |
| -------------------------- | ---------------------------------------- | --------------------------------------- | ---------------------------------------------------------- | ------------ |
| Display server             | Native                                   | Native                                  | Relaunches under XWayland on Wayland                       | `unverified` |
| Recording and system audio | Desktop `getUserMedia` (packaged)        | Same call                               | Same call through the ScreenCast portal; audio not checked | `1:1`        |
| Native cursor capture      | Native helper                            | Cursor in the pixels                    | Cursor in the pixels                                       | `pending`    |
| Webcam track               | Separate file                            | Separate file from build 19041          | Bubble recorded into the screen                            | `unverified` |
| Control bar, shade         | Excluded from capture                    | Excluded from build 19041               | No exclusion: bar in the video, no whole-display border    | `unverified` |
| Click zoom                 | Click hook, needs Accessibility          | Click hook                              | Click hook, X11 and XWayland windows only                  | `unverified` |
| Screenshots: Screen, Frame | `screencapture`                          | `desktopCapturer` crops                 | Screenshot portal pixels, Windows backend                  | `unverified` |
| Screenshots: Window        | Disabled                                 | Disabled                                | Disabled                                                   | `pending`    |
| Capture overlay and toast  | Panels that join all Spaces              | Plain windows, `screen-saver` level     | Plain windows under XWayland                               | `unverified` |
| Editors, export, library   | Renderer code and the vault              | Same code                               | Same code                                                  | `1:1`        |
| Text recognition           | Apple Vision                             | Windows.Media.Ocr                       | Unavailable                                                | `unverified` |
| Transcription              | Apple silicon only                       | x64 only, engine from two wheels        | x64 only                                                   | `unverified` |
| Permissions                | Screen, mic, camera, Accessibility       | Mic and camera panes                    | Reported as granted                                        | `unverified` |
| Shortcut defaults, labels  | `⇧⌘` and `⌃⌘` glyphs                     | `Ctrl+Alt+…` text                       | Falls back to the macOS defaults, text labels              | `unverified` |
| Closing and quitting       | App stays in the menu bar; `Cmd+Q` quits | Hides to the tray; `Ctrl+Q` quits       | Closing the window quits                                   | `unverified` |
| Tray icon                  | Template PNG                             | `.ico`                                  | Template PNG (AppIndicator on GNOME)                       | `unverified` |
| Launch at login            | Login item                               | Login item                              | Not applied                                                | `pending`    |
| Dock toggle                | Activation policy                        | Hidden                                  | Shown but does nothing                                     | `pending`    |
| Auto-update                | `latest-mac.yml`                         | `latest.yml`, NSIS                      | `latest-linux.yml`; deb and rpm install only from Restart  | `unverified` |
| Packages and signing       | Signed and notarized DMG and zip         | Unsigned (signing hook is a no-op)      | Unsigned AppImage, deb, rpm                                | `pending`    |
| CI                         | Playwright E2E gates PRs and releases    | Release build, OCR and speech workflows | Release build only                                         | `pending`    |

## Decisions

- **One table, kept by the PR that changes a branch.** _Rejected:_ a separate audit pass, which drifts. _Reopen when:_ a platform drops out of support.
- **No Windows or Linux E2E lane; the macOS job gates releases.** Both are covered by the build plus manual QA. _Rejected:_ paying for lanes before there is a reason. _Reopen when:_ a platform regression ships that a lane would have caught.

## Gotchas

- Rows change status only with named evidence (date and build) of a hardware run.
- Linux was built and launched on Fedora GNOME, which is not the same as verified: see [Linux XWayland and portal capture](/desktop/linux-xwayland-and-portal-capture/).
- The renderer picks Windows copy with `isWindowsHost()`, so Linux gets macOS wording and settings wherever only Windows is special-cased.
- `uiohook-napi` is patched and must be rebuilt for Electron on every platform before packaging.
