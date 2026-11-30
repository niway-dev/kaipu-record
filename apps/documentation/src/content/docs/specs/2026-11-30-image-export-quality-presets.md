---
title: Image export quality presets
description: Purpose-named export rows for the image editor, and a Maximum quality row that keeps every added image's pixels.
---

**Tracker:** [NIW2-914](https://linear.app/niway/issue/NIW2-914) — annotated image exports come out blurry.

## Summary

The image editor exports at the base image's pixel density. Every added image (another crop, a
pasted screenshot) is drawn at the size it occupies on the canvas, in base pixels, so a crop shrunk
on the canvas loses its extra pixels at 1×. The Export popover also names its choices in developer
terms (`1×`, `2×`, "Custom"), so a non-technical person cannot tell which one keeps detail.

This change gives the popover purpose-named rows, as the recording export sheet already does, and
adds **Maximum quality**: a PNG at the smallest whole scale at which no image loses pixels.

| Decision                                                                                                                                                                                                                                                        | Why                                                                                                                                                                 | ADR  |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- |
| Rows: Recommended (PNG 1×, default), Maximum quality, For web (WebP 0.8, longest side 1920), Light (JPEG 0.7, longest side 1280), Advanced (collapsed manual format, quality and scale)                                                                         | A person picks by what the file is for, not by codec; same pattern as the recording export sheet                                                                    | none |
| Maximum quality = PNG at `ceil(max over images of nativePx / placedPx)`, at least 1, at most 4, then clamped so no side exceeds 8192 px                                                                                                                         | Keeps every pixel any image has, never upscales a composition whose images are all at native size                                                                   | none |
| A hint shows when some added image needs more than 1× and the planned export is below that scale (any row); when even Maximum quality had to be capped, the hint says so instead (clickable off Maximum, plain on it, and the "No detail lost" chip is dropped) | The person learns that detail is being lost before exporting, and is not told Maximum keeps everything when it cannot                                               | none |
| The 2× scale stays, under Advanced, with a label that says what it does                                                                                                                                                                                         | Existing users keep it; the label explains it                                                                                                                       | none |
| Advanced Scale also offers "Highest detail" (the needed scale)                                                                                                                                                                                                  | A Maximum quality row edited under Advanced keeps its scale and still shows a checked option                                                                        | none |
| AVIF and ICO out of scope                                                                                                                                                                                                                                       | Chromium's canvas cannot encode AVIF and mediabunny writes none; an encoder dependency is not worth it for screenshots. ICO is an icon format, not a screenshot one | none |

**Out of scope:** AVIF (convert externally, e.g. `ffmpeg -i in.png -c:v libaom-av1 -still-picture 1 -crf 20 out.avif`), ICO, Copy/Save changes (they stay PNG 1×), PDF.

## How the needed scale is computed

For each image annotation, the visible native pixels are `pixelWidth × crop.w` (whole asset when
there is no crop), and the placed size is its visible width in base pixels (`w × baseNaturalW`).
Their ratio is how much that image is shrunk. The same applies to the base when it was resized
(`basePlacement`). The needed scale is the ceiling of the largest ratio, because the compositor
rasterizes at whole multipliers. Heights give the same ratio for a uniform resize; the larger of the
two is used.

Illustrative: a base 1000 px wide, and a 1200 px crop placed 600 px wide → ratio 2 → export 2×.

## Verification

- Unit tests: the needed scale (no images, native size, shrunk, cropped, enlarged, resized base,
  the 4× and 8192 px caps), the new presets and plans, the hint condition.
- The reported example, or a faithful reproduction, exported with Recommended and Maximum quality,
  with source and output pixel sizes recorded.
