---
title: Video background
description: How a recording gets the screenshot beautify look (preset, padding, corner radius, shadow) as the outermost step of the preview, the MP4 and the GIF, inside a fixed output size.
lastVerified: 2026-12-11
paths:
  - apps/kaipu-record/src/renderer/src/features/video-editor/background.ts
  - apps/kaipu-record/src/renderer/src/features/video-editor/background-edits.ts
  - apps/kaipu-record/src/renderer/src/features/video-editor/components/preview-background.ts
  - apps/kaipu-record/src/renderer/src/features/video-editor/export
  - apps/kaipu-record/src/renderer/src/features/screenshots/beautify
  - apps/kaipu-record/src/shared/ui-map.ts
---

## What it does

A recording can sit on a background, the same look the screenshot editor calls beautify: a preset
(18 today, including `none`), a padding, a corner radius and a shadow. The picture shrinks inside
the padding, gets the radius and the shadow, and the output size never changes. The preview, the
MP4 and the GIF all show it, and the original file on disk is untouched.

## How it works

1. The three numbers are the screenshot editor's sliders (padding 0 to 96, radius 0 to 28, shadow 0
   to 100), read at a 1080 px high output and scaled by height. Both editors import the same preset
   table and ranges; the video side adds only the scene field.
2. The background is stored on the scene beside the other edits, additively. The default is `none`
   with all numbers 0, which draws exactly the plain picture. An unknown preset reads as `none`,
   numbers clamp, and undo covers it. Picking a preset while padding, radius and shadow are all 0
   applies a starter look (60 / 10 / 64) in the same undo step, so the pick is visible at once.
3. The composer finishes the picture first (redactions, annotations, zoom crop, framing, cursor and
   [webcam](/features/webcam/)), then fills the output with the preset paint and draws the picture
   inset, clipped to the radius, with the shadow. The camera therefore stays inside the picture.
4. One pure geometry returns the box the padding leaves, the picture rectangle, the radius and the
   shadow. The preview applies it as CSS at its displayed size and the export applies it as canvas
   calls at the output size, so they cannot disagree about where the picture sits.
5. Fixed-canvas presets (Vertical, Square) frame the recording into the box the padding leaves, on a
   card of that size. The card, not the whole target canvas, gets the radius and the shadow, and the
   background replaces the letterbox.
6. The fill and the blurred shadow are identical in every frame, so they are rendered once into a
   cached output-sized canvas and blitted per frame. A scene with no background never builds it.
7. The export reuse fingerprint carries the background revision (`bg1`) and the background itself
   only when a preset other than `none` is drawn. With `none` the three numbers are stored but not
   drawn, and the sliders are disabled.

## Contracts

- **A plain scene is unchanged.** Its fingerprint, its pixels and its old exports stay as they were.
- **The picture keeps its aspect.** The padding insets on the shorter axis and the picture is as
  large as fits, so a 16:9 picture is not squashed (a uniform inset would squash it by about 4% at
  padding 48).
- **Padding is capped at 25% of the output's smaller dimension and the radius at half of the
  picture's smaller side.** A tall output such as 128x2160 scales the padding by 2, and the cap
  keeps the picture inside the canvas. It binds only above a 1:2.8 aspect, so no preset moves.
- The editor declares the `editorVideo.background` area with `default` and `set` states in the UI
  map.

## Decisions

- **The video uses the screenshot's presets and three numbers, shared and not copied:** the owner
  asked for the same look, and the preset table already has a preview form and a canvas form.
  _Rejected:_ a separate video model (two lists drift). _Reopen when:_ users want wallpapers or
  custom colours; extend the shared table so both editors get them.
- **The background is part of the edit, stored additively in the scene:** a default scene draws
  today's picture, undo works, and the export is a new file. _Rejected:_ a preview-only background
  (a lie about the output).
- **It is drawn last, inside a fixed output size:** everything earlier is the picture, and the
  background is a frame around it. _Rejected:_ growing the canvas by the padding (breaks every
  preset's size and a 16:9 recording stops being 16:9), drawing before the zoom crop (the zoom would
  magnify the padding and Fill would crop it), and an FFmpeg post-pass (the mediabunny worker
  already draws every other layer). _Reopen when:_ the owner wants the camera bubble over the
  background edge (the webcam step then moves after the background), or a device-frame preset needs
  the padding to grow the canvas (a new preset kind, designed on its own).
- **One geometry feeds the preview and the export, and the preview uses the preset's literal paint:**
  so both match in placement and colour in the light and dark themes. _Rejected:_ the screenshot editor's theme-token colours, which made a Dark preview near-white in
  the light theme while the file was near-black.
- **The fill and shadow are cached per size, preset and picture rectangle:** without a GPU the
  per-frame fill and blur cost 15 ms at 1080p and 27 ms at 1440p against a 16.7 ms budget at 60
  fps; cached, they cost 7 ms and 13 ms with identical pixels.
- **The background hashes into the export only when drawn:** hashing a `none` background would
  invalidate every old export.

## Gotchas

- The preview must never use the preset's `css` theme tokens; use the paint.
- Changing how the background draws means bumping its compose revision, or old exports are reused.
- The background module is pure and bundled into the export worker, so it must not import React or
  the DOM.
- Related: the [video editor timeline](/features/video-editor-timeline/) and the
  [image editor canvas](/features/image-editor-canvas/), which owns the beautify look this reuses.
