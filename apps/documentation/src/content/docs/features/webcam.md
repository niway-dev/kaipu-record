---
title: Webcam track and camera layer
description: How the webcam is recorded as its own file, kept out of the screen capture, and composed by the editor as a viewport layer with shapes and animated parts.
lastVerified: 2026-12-11
paths:
  - apps/kaipu-record/src/main/recording/camera-bubble-window.ts
  - apps/kaipu-record/src/renderer/src/features/recording
  - apps/kaipu-record/src/renderer/src/features/camera-bubble
  - apps/kaipu-record/src/renderer/src/features/video-editor/webcam
  - apps/kaipu-record/src/renderer/src/features/video-editor/export
  - apps/kaipu-record/src/shared/camera-bubble.ts
---

## What it does

While recording, a floating camera bubble shows the user's face, but the screen file never contains
it. The camera is recorded as a second raw file beside the screen. The editor, every export and
Share compose it back as a layer the user can move, reshape and animate, so a bad framing can be
fixed after the take.

## How it works

1. The recorder renderer encodes the webcam into `.kaipu/<id>.webcam.mp4` (H.264, no audio) from a
   second camera stream and a second writer session, moved into the vault by the same finalize
   call. The file is raw: no mirror, no framing crop. A camera that cannot open, or ends mid-take,
   never fails the take.
2. Both outputs are stamped from one renderer clock. The webcam's start offset and its quality
   (exact or estimated) are stored on the sidecar under `webcam`, with the recorded layout, size,
   fps and the gaps where the camera was off. Pause and resume act on both sources together.
3. The bubble window is content-protected from creation, so the OS capture excludes it while it
   stays visible. The camera check script (`bun run webcam-track:check`) reports the offset.
4. The editor seeds a global layout from the recorded one: shape, size, corner, position, mirror,
   framing, shrink-during-zoom and shadow. Shrink-during-zoom starts off (scale 1); the Camera panel
   checkbox turns it on at 0.7. Segments (hidden, or a "part" that overrides position)
   are anchored in source seconds and follow cuts.
5. One composer draws the layer last, after the zoom crop and after the framer, for the MP4 and GIF
   workers alike. The preview draws it above the content and below the chrome, as a second video
   kept in step by the frame clock. The camera state is a pure function of the webcam scene and
   source time.
6. Share composes the camera at its recorded layout. Its reuse fingerprint includes that layout, so
   an older export without the face is never reused.

## Contracts

- **The screen file stays screen-only.** The original has no face in it; a recording without a
  `webcam` sidecar entry is unchanged.
- **Removing a local copy is refused while a webcam file exists**, because the cloud does not carry
  it yet. Remove deletes it and rename moves it with the id.
- **The session stays additive.** An absent `webcam` key means no camera, wrong types reject the
  session, numbers clamp, overlapping segments are dropped, and older builds ignore the key.
- **Missing corner radius reads as 0.18** everywhere, so older sidecars and sessions render as
  before without a migration.

## Decisions

- **A second file, encoded in the recorder renderer, on one clock:** the recorder already owns every
  encoder, the pause and stop order and the error path. _Rejected:_ a second track in the same MP4
  (players show only the first, and the "original" would carry the face), compositing at record
  time (the same burned-in pixels), encoding in the bubble's renderer (a second clock), and audio
  cross-correlation (one clock makes it unnecessary). _Reopen when:_ a camera-only scene needs more
  than one webcam file per recording.
- **The bubble is excluded by window content protection, never by hiding it:** the user sees their
  framing while recording and the screen must still be recorded correctly. _Rejected:_ hiding the
  bubble during the take, and a native capture module as the default. _Reopen when:_ a macOS release
  stops excluding in-process windows from the app's own capture.
- **Turning the camera off mid-take parks the window instead of destroying it:** a running capture
  leaves out only windows that were on screen when it started, so a window created mid-take was
  captured. Whether a running capture picks up a window that only drops its protection was never
  verified. Both camera streams are released so the in-use light goes off, and the file holds its
  last frame. A camera that cannot reopen ends the file and the notice says the face went into the
  screen. The native capture path has no such fallback ([native capture crops at the source](/architecture/decisions/0047-native-capture-crops-at-the-source-streams-window-geometry-and-drops-the-bubble-fallback/)). _Reopen when:_ a hidden-then-shown window is
  seen leaking into the capture.
- **The camera is a viewport layer, not content:** drawn after the zoom crop so the face stays where
  the user put it, and after the framer so Fill never crops it. _Rejected:_ content-pinned like
  annotations (the face would zoom out of frame), per-zoom webcam settings, and burning mirror or
  framing into the file (destructive). _Reopen when:_ users ask for the bubble to follow zoomed
  content, or the webcam becomes the subject of a scene.
- **A part overrides position only, and animates on a curved route:** a part lasts 10 seconds or
  less and defaults to a 700 ms ease-in-out slide. Easing offers four presets and the camera
  travels on a curve bent toward the frame centre, with any overshoot limited to the room before
  the edge. A part is written only when the user drops the bubble and answers "only for this part".
  _Rejected:_ a button that creates parts (the lane filled with parts that did nothing), and a
  custom cubic-bezier. _Reopen when:_ users want a different exit transition, per-part framing, or a
  real spring.
- **Hiding is instant for now:** the 200 ms fade and per-part size animation are not built. The
  composer revision moves whenever a scene would draw different frames.
- **Shape is a named list plus a separate corner radius:** circle, rounded (labelled "Square") and a
  fixed 3:4 rectangle, with the corner as a share of the shorter side. Size means the height, the
  bubble window's width follows the shape, and one geometry module serves the bubble, the editor and
  the export. _Rejected:_ aspect plus radius fields now. _Reopen when:_ a second rectangle or a free
  aspect is asked for.

## Gotchas

- The shape and corner both live in a part's override today; the parser keeps them.
- On Linux the webcam track is skipped.
- Owner QA of the bubble's exclusion on real takes was still pending when this doc was written.
