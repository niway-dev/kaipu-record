---
title: Screenshot capture flow
description: How a screenshot is chosen on the overlay, where the capture widget docks, and where a finished capture ends up (preview card or editor).
lastVerified: 2026-12-11
paths:
  - apps/kaipu-record/src/main/screenshots
  - apps/kaipu-record/src/renderer/src/features/screenshots
  - apps/kaipu-record/src/shared/types/screenshot-capture.ts
---

## What it does

A capture shortcut opens a full-display overlay. The user picks Screen or Frame (a box drawn on the
sheet), then presses Capture or Copy on one toolbar, the capture widget. The shot is saved to the
Library first. It then ends in a small preview card, or in the editor when the user chose that. The
main window stays hidden unless the user asks for it.

## How it works

1. The overlay draws the selection. Frame remembers its last box per display. Window mode exists in
   code and is switched off: the widget shows a disabled "soon" chip. A capture request is a mode
   asked of a per-platform backend, which answers captured, cancelled or unsupported, never null.
2. The widget is one toolbar for screenshots and recordings. It docks to the display's work area,
   centred, a fixed gap above the bottom edge. If the selection reaches the band the widget would
   occupy, it jumps to the top edge and returns when the box leaves. With no free edge (Screen mode,
   or a full-height box) it stays at the bottom and covers that strip.
3. The widget is hidden before pixels are taken, so it never appears in the capture. The countdown
   for a recording runs inside the widget, which stays visible and dims.
4. A pure policy, `decideAfterCapture`, turns the action and the settings into the outcome. Capture
   follows the `screenshotAfterCapture` setting (`preview` by default, or `editor`) and copies only
   when automatic copy is on. Copy always copies and always ends quietly.
5. The quiet path draws in the capture toast window: the shot fills the card, Saved and Copied are
   visible at rest, and Edit, Close and the state buttons appear on hover. Edit, or a click on the
   image, opens the saved capture in the editor and dismisses the card.
6. A Copy confirmation card auto-hides after 1.8 seconds even under the pointer; any other card
   waits 10 seconds.

## Modes & flags

| Flag / Mode                                              | Default   | Precedence & scope                               | What changes when ON                                    | Retire when                    |
| -------------------------------------------------------- | --------- | ------------------------------------------------ | ------------------------------------------------------- | ------------------------------ |
| `screenshotAfterCapture`                                 | `preview` | App-wide setting, read when the capture starts   | `editor` opens the saved capture instead of the card    | Never; it is a user preference |
| `captureWidget.screenshotExpanded` / `recordingExpanded` | compact   | One remembered choice per capture type           | Labels, On/Off words, device menus and the size readout | Never                          |
| `WINDOW_MODE_ENABLED`                                    | `false`   | Constant in `shared/types/screenshot-capture.ts` | Window mode becomes selectable                          | When window capture ships      |

## Contracts

- **Never claim success for a failed copy.** A failed save or copy shows the recovery card.
- **A capture that landed nowhere opens the editor.** It holds the bytes and can retry.
- **Quiet capture never brings the main window forward.** Only Edit, the Dock, the tray or an
  app-switcher activation reveal it.

## Decisions

- **One toolbar for both intents, docked to the work area, not to the selection:** a widget that
  follows the box meant several pieces to place and keep in sync. The work area already excludes the
  Dock, taskbar and menu bar. _Rejected:_ a side panel, and a translucent widget for full-screen
  selections (a second state to learn for a case that is accepted). _Reopen when:_ the bottom
  position hides what people need to see in common captures.
- **The widget is one compact line, and a bare Control tap expands it:** each chip carries its key
  badge, so there is no hints row. The toggle fires on release only if no other key was pressed, so
  copy shortcuts are not toggles. _Rejected:_ keeping the three-row toolbar, which the owner tested
  and found too much, and a button-only toggle. _Reopen when:_ the Control tap collides with a
  platform shortcut that cannot be worked around.
- **Expanded or compact is remembered per capture type:** recording needs labels and switches more
  often than a screenshot. _Rejected:_ one shared choice, which moved the toolbar on every switch.
  _Reopen when:_ the owner wants it shared.
- **Recording reuses the capture overlay as its picker:** the overlay is the one "this display or
  this selection" picker, and the record intent shows the Record button there; the capture intent
  has none. _Rejected:_ a second picker for recording. _Reopen when:_ recording needs a choice the
  overlay cannot offer.
- **Frame shows a ratio menu and Screen a read-only display chip:** the area is chosen on the canvas,
  so the toolbar carries only what the canvas cannot. _Reopen when:_ a mode needs a control the
  canvas cannot hold.
- **The entrance follows the dock edge:** a toolbar docked at the bottom rises with a slight bounce,
  one docked at the top drops in, and a jump to the other edge does not replay it. Reduced motion
  turns it off. _Reopen when:_ the motion is reported as distracting.
- **Expanded is always one row and degrades by width:** it drops the disabled Window chip, then the
  size readout, shortens names, drops the On/Off words, and last falls back to the compact look; the
  saved choice stays expanded. _Rejected:_ wrapping, which pushed the primary button to a second row,
  and scaling, which shrinks text and hit targets. _Reopen when:_ a supported display cannot fit the
  compact row.
- **Capture and Copy both end in the preview card; the editor opens only when asked:** the editor
  coming forward after every capture was the disruptive part, and a setting keeps the flow for users
  who annotate every capture. _Rejected:_ always preview, editor and preview together (two competing
  surfaces), and a second floating window for the preview. _Reopen when:_ most cards end in Edit, or
  users need a fully silent Copy confirmation.
- **Window mode lists windows with an OS scripting tool and takes pixels by window id:** a JXA call on
  macOS and a PowerShell script on Windows behind a `WindowLister` port, so there is no native
  module. Pixels come from `screencapture -l` or the window's `desktopCapturer` source, with a screen
  crop only as a fallback. _Rejected:_ Apple's own window picker, a native enumeration module (a
  second Electron ABI rebuild), and a thumbnail grid. _Reopen when:_ the PowerShell listing measures
  above 800 ms from shortcut to first highlight, or a macOS release stops returning window bounds
  without extra permission.
- **Area was removed in favour of Frame:** same gesture, different memory, so a fourth mode added
  nothing. Stored `area` migrates to `frame`. _Rejected:_ keeping Area as a mode.
- **Pixels come from each platform's native path behind one typed request and result:** macOS keeps
  `screencapture` (Retina, colour management), Windows crops `desktopCapturer` output, Linux reuses
  that backend with the portal; other platforms answer unsupported, never null. _Rejected:_ one
  capture engine for every OS (gives up `screencapture`'s quality), and null until Windows works.
- **The overlay is shared UI that never captures:** it answers main with a display and a rectangle,
  or cancelled. Main hides every overlay and waits for the hide acks plus an 80 ms settle, so it is
  never in the shot. _Rejected:_ a frozen backdrop (a full-resolution capture of every display at
  open). _Reopen when:_ overlay creation exceeds 300 ms on a packaged build despite the prewarm, it
  is not clickable on Windows above 150% scaling, or Frame and Screen are used in fewer than 1 in 20
  captures three months after launch.
- **No native module for screenshots:** macOS shells out to `screencapture`, Windows uses Electron's
  `desktopCapturer`. Screen mode uses `-R` with the display bounds, because the 1-based index of `-D`
  has no documented mapping to Electron display ids. _Rejected:_ ScreenCaptureKit or
  Windows.Graphics.Capture bindings (a second ABI rebuild), and `ms-screenclip:`, which never signals
  completion or cancel. _Reopen when:_ a macOS release restricts `screencapture` for third-party apps.

## Gotchas

- Window mode code is present but gated by `WINDOW_MODE_ENABLED`; do not read the listing code as
  shipped behaviour.
- The main window can reveal on macOS Cmd+Tab through `did-become-active`; Electron's `activate`
  covers only the Dock and relaunch. Overlay activation is ignored while a capture is in progress.
- Focus and window stacking after a quiet capture still need validation on macOS and Windows.
- Windows crops depend on DPI arithmetic; the scale fixtures in `capture-geometry.test.ts` guard it.
