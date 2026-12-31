---
title: Native cursor capture for areas, windows and the webcam
description: How the macOS ScreenCaptureKit helper records a display area, a single window and a take with the webcam without the OS cursor, and how the cursor track is normalized to each source.
lastVerified: 2026-12-11
paths:
  - apps/kaipu-record/native/encoded-capture
  - apps/kaipu-record/src/main/recording/native
  - apps/kaipu-record/src/main/recording/cursor-tracker.ts
  - apps/kaipu-record/src/main/recording/captured-display.ts
  - apps/kaipu-record/src/main/recording/window-geometry-log.ts
  - apps/kaipu-record/src/main/recording/recording-hub.ts
  - apps/kaipu-record/src/renderer/src/features/recording
  - apps/kaipu-record/src/shared/native-capture.ts
  - apps/kaipu-record/src/shared/cursor-track.ts
  - apps/kaipu-record/src/shared/analytics.ts
---

## What it does

On macOS a take can be recorded by a ScreenCaptureKit helper that leaves the OS cursor out of the
picture, so the editor draws an editable cursor on top. The helper handles a whole display, a
display area, a single window, and a take with the webcam on. Microphone and system audio still
come from Chromium. A source or setting the helper cannot handle (a non-screen, non-window source,
or the watermark) is refused before the take and records through Chromium as before.

## How it works

1. The helper is a Swift binary that sends encoded video packets to the muxer. It has no
   compositor, so nothing in it can crop or draw. Its version string names the protocol
   (`source-rect window-geometry continuous-clock`); main checks it before a take, so a stale binary
   fails closed and the take falls back to Chromium.
2. **Area.** The helper crops with `sourceRect` and the output uses the same size the compositor
   would have used for the area, so sidecar sizes and the editor are unchanged. The poster is cropped
   to the area too. See [area recording](/desktop/recording-pipeline/#area-recording) for the
   Chromium path.
3. **Window.** The helper records one window at a fixed output size, measured by the renderer and
   validated by main. When the window resizes, ScreenCaptureKit scales it to fit and reports where
   the content landed, and the helper streams a `geometry` frame (on-screen frame plus content
   placement) whenever either changes.
4. Main's cursor tracker maps each sample against the geometry in force at that sample's time
   (`WindowGeometryLog`), so the cursor sidecar is already in picture coordinates. It stays
   `version: 1` with the display id `window:<CGWindowID>`; the editor and export are untouched.
5. Main resolves everything the helper needs. It turns the source id into a display id, an area
   into a rectangle (it must equal the hub's area and fit the display) and `window:<n>:0` into the
   window number. A window that is not on screen is refused and the take uses Chromium.
6. The webcam records as usual, in its own file (see [webcam](/features/webcam/)). The helper
   excludes the whole Electron process, so the bubble never appears in the screen video.

## Modes & flags

| Flag                    | Default                  | Effect                                                                               |
| ----------------------- | ------------------------ | ------------------------------------------------------------------------------------ |
| `native-cursor-capture` | `true` on every platform | Use the helper when the source and settings allow it. The helper runs on macOS only. |

The PostHog flag was deleted on 2026-11-12, so a `true` default never consults PostHog: there is no
remote kill switch. Turning it off takes a new build, or a local pin in a dev build (see
[analytics and flags](/desktop/analytics-and-flags/)).

## Decisions

- **An area is cropped at the source with `sourceRect`, at the same encode size the compositor
  uses:** the native path has no compositor, and one property does the crop.
  _Rejected:_ recording the whole display and cropping in a canvas (it brings back the compositor
  the native path skips and doubles the pixel work).
- **A window is recorded at a fixed output size and its geometry is streamed:** the muxer and the
  sidecar want one picture size per take, and ScreenCaptureKit scales into a fixed frame and reports
  the content rectangle. _Rejected:_ restarting the stream at the new size on every resize (it
  cuts the video and adds a second epoch). The measurements are in the [window spike](/backlog/cursor-free-capture-diagnostic/).
- **The cursor is normalized once, per sample, by the writer; the sidecar stays version 1:**
  every consumer (pause detection, camera path, click markers, painter) keeps ignoring the source
  kind. _Rejected:_ a version 2 sidecar with a per-sample frame. _Reopen when:_ ScreenCaptureKit
  stops delivering the content rectangle and scale for windows, or geometry lag exceeds one video
  frame: then the sidecar carries the geometry and consumers map it.
- **Main resolves display and window ids:** the renderer only knows Electron's source id, and a
  wrong number would record a different window. _Rejected:_ trusting ids sent by the renderer.
- **No face-in-screen fallback under native:** the helper excludes the whole Electron process, so no
  replacement window can enter the video. A webcam that cannot open, is unplugged or ends mid-take
  leaves the bubble as it is and shows a "camera stopped" notice; the editor hides the bubble from
  that point because the file has no frame there (`webcamHasFrameAt`, `WebcamGapLog`). A webcam
  missing at the start keeps the take native, without a webcam file. _Rejected:_ switching to
  Chromium on a webcam failure (it gives up the cursor-free picture for a camera problem), and
  drawing the face into the screen video after a failure (the burned-in problem the
  [webcam](/features/webcam/) doc rejects). _Reopen when:_ Chromium gains a cursor-exclusion
  constraint on macOS, which ends the helper being the only cursor-free path.
- **A closed window ends the take and saves it; a minimized window or one moved to another Space
  keeps it running:** closing makes ScreenCaptureKit stop the stream with an error, while minimizing
  only stops frames and leaves the stream alive, so the video holds the last frame and nothing
  pauses automatically.
- **Audio stays on Chromium:** a second audio pipeline would need a new mixer and ducking port.
  _Rejected:_ native audio capture in the helper. _Reopen when:_ loopback audio becomes available
  outside Chromium's desktop capture, or the duplicate acquisition is measured too costly.

## Gotchas

- Window spike measurements (macOS 27, one display, fixed 580x384 output): Electron's
  `window:<n>:0` equals the CGWindowID. Resizing to 797x497 gave a content rectangle of
  579.99x361.68 at scale 0.72; resizing to 398x301 gave 507.74x384.00 at scale 1.27.
- Closing a window sends a suspended frame, then a stopped frame, then a stream error about 0.3 s
  after the close; the helper treats that as the end of the take. Minimizing sends no frames for
  8.7 s while the stream stays alive.
- Moving a window to another Space was not measured. Two displays for the cursor coordinate origin
  were not measured either.
- An idle window delivers few frames because ScreenCaptureKit sends on change; the cadence was
  never explained.
- A window take has a cursor track only under native. Under Chromium Electron cannot read another
  app's window frame, so there is none.
- The hub does not swap the camera bubble for an unprotected window while a native session is open:
  the helper excludes every window of the app, so the swap could not put the face in the video.
