---
title: Text annotations
description: How a text label is modelled, measured, edited and exported in the screenshot and video editors, and what the two still duplicate.
lastVerified: 2026-12-28
paths:
  - apps/kaipu-record/src/renderer/src/features/screenshots/annotations
  - apps/kaipu-record/src/renderer/src/features/video-editor/annotations
  - apps/kaipu-record/src/renderer/src/features/video-editor/export/overlay-raster.ts
  - apps/kaipu-record/src/renderer/src/features/video-editor/components/overlay-options.tsx
  - apps/kaipu-record/src/renderer/src/features/video-editor/components/inspector/annotation-inspector.tsx
  - apps/kaipu-record/src/renderer/src/features/video-editor/scene.ts
---

## What it does

Both editors let you place a text label, edit it in place, resize it and export it as drawn. A
corner handle scales the text; a side handle sets the width it wraps to. They share the model and
the maths, not the interaction layer.

## How it works

1. A label is `x`, `y` (top-left, normalized), `text`, `color`, `size` and optional `width` and
   `fontPx`. `"\n"` in `text` is content.
2. `annotations/tools.ts` owns the geometry: `resolveFontPx`, `textLines` and `textBoxPx`. Preview,
   hit test, handles (`handles.ts`) and both export paths call them.
3. Editing overlays a `<textarea>` on the label and hides the label. Plain Enter or blur commits,
   Shift or Alt + Enter adds a line, Escape cancels, emptying a screenshot label deletes it.
4. Double-click reopens a label with the caret at the end. In the canvas screenshot editor with the
   Select tool and Inspect off, double-click on empty space starts a new one.
5. `text-editor-fit.ts` places and sizes the textarea in both editors. It grows sideways when the
   label has no wrap width.
6. Export writes one `<tspan>` per wrapped line (`compositor.ts` for images, `overlay-raster.ts`
   for video), because SVG text neither wraps nor honours a newline.

## Contracts

- `width` and `fontPx` are optional. Absent means: break only on typed newlines, and use the preset.
  Saved labels need no migration.
- `size` indexes the XS/S/M/L presets; `fontPx` wins over it. Picking a preset clears `fontPx`, and
  while `fontPx` is set no preset is highlighted and a `Custom` chip shows.
- With a `width` the text wraps by words and the box grows taller. A word too long for one line is
  broken mid-word, as the textarea does; nothing is clipped.
- Text has four corner handles and two side midpoints. A corner scales the font by the pointer's
  distance from the opposite edge, clamped to 6–400 px, and scales `width` with it; the label's
  top-left does not move. Dragging the west side keeps the right edge.
- Only `tools.ts` indexes `TEXT_PX` or `STEP_PX`; `one-owner.test.ts` fails otherwise.

## Decisions

- **One owner for text geometry, shared by both editors:** every consumer needs the box, and private
  copies drifted until a user hit each one. _Rejected:_ each renderer measuring for itself, or an
  owner only one editor uses. _Reopen when:_ the box must use real glyph metrics everywhere; change
  the owner, not the callers.
- **The box governs the text:** `width` and the wrapped line count define the outline, hit box,
  handles and export. _Rejected:_ a box inferred from the longest line only. _Reopen when:_ a label
  needs a fixed height or clipping.
- **A corner writes a free `fontPx`:** a slow drag is continuous. _Rejected:_ snapping to the four
  presets, which made it jump. _Reopen when:_ the size must be a preset for another consumer.
- **SVG text plus an overlaid textarea:** nothing can type into a canvas, and Excalidraw does the
  same. _Rejected:_ a canvas text editor. _Reopen when:_ the textarea cannot be made to match the
  label, for example with rich text.
- **The two interaction layers stay separate:** the video one adds a time window and playback; the
  screenshot one adds crop, canvas and undo. _Rejected:_ one layer for both. _Reopen when:_ a text
  editing fix again has to be made twice; extract the textarea lifecycle into one hook first.
- **The selection outline is a solid rectangle:** a dashed one read as "still loading" and competed
  with the corner dots. _Reopen when:_ selection becomes hard to see on real captures.

## Gotchas

- The inline editor (arm-on-next-frame blur, focus and size effect, commit path) is written twice.
  A change to one layer usually belongs in the other.
- The video editor's inline textarea ignores the label's `width` (`wrap="off"`) and types in the
  current tool colour, so reopening a wrapped or differently coloured label does not match it.
  Emptying a label there keeps the old text instead of deleting it.
- In the video layer capture the pointer on the layer, not on the node under it: a `<tspan>` is
  re-rendered or removed, and `dblclick` needs both clicks on one target. The screenshot layer's
  move drag still captures on the target.
- The canvas export bounds (`canvas-geometry.ts`) measure glyphs with a 2D context, not only the
  `textBoxPx` estimate, so wide glyphs are not cut off.
- jsdom has no layout: no test checks that the textarea visually matches the label.
