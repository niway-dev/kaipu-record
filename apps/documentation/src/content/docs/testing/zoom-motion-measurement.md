---
title: "Testing: zoom motion measurement"
description: "Recover the camera's zoom and pan from an exported MP4, compare it with a reference recorder, and the targets the next zoom round is measured against."
---

# Zoom motion measurement

Unit tests prove the camera math; they cannot say whether a zoom _looks_ natural. The zoom v3
stack passed every test and still read as robotic in a real export, because nothing compared
the exported motion with a recorder that gets it right. This tool does that comparison.

`apps/kaipu-record/scripts/zoom-motion/camera_motion.py` reads an exported video and recovers
the camera from the pixels: for each pair of consecutive frames it matches ORB features and
fits a scale + translation. A scale change is a zoom ramp; a translation with no scale change
is a pan.

## Run it

The tool needs Python 3 with OpenCV. Nothing installs it for you; use a throwaway venv:

```bash
python3 -m venv /tmp/zoom-motion-venv
/tmp/zoom-motion-venv/bin/pip install -r apps/kaipu-record/scripts/zoom-motion/requirements.txt

# Measure a video (writes a per-frame CSV and prints the report)
/tmp/zoom-motion-venv/bin/python -I apps/kaipu-record/scripts/zoom-motion/camera_motion.py \
  measure "<export>.mp4" --csv /tmp/candidate.csv [--start 0] [--duration 150]

# Print the report again from a saved CSV (no video needed)
/tmp/zoom-motion-venv/bin/python -I apps/kaipu-record/scripts/zoom-motion/camera_motion.py \
  report apps/kaipu-record/scripts/zoom-motion/baselines/2026-12-09-screenflare-reference.csv
```

A 75 s 60 fps video takes about a minute on an M-series Mac.

## Reading the report

| Field              | Meaning                                                                                                                       |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------- |
| zoom event `dur_s` | How long the scale kept changing. Only the part above the noise floor counts, so real ramps are a bit longer.                 |
| `ratio`            | Scale change of the event: `> 1` zooms in, `< 1` zooms out.                                                                   |
| `peak_at`          | Where the fastest frame falls in the ramp, `0..1`. `0.5` is a symmetric S-curve; lower is a fast-start, long-settle ease-out. |
| hold               | The stretch between a zoom-in and the next zoom-out: the camera is zoomed in.                                                 |
| `pan moves/s`      | How often the camera reframes while zoomed in. `0` means the camera sits still.                                               |

Thresholds (constants at the top of the script): a frame is part of a zoom ramp when its
`|Δ ln scale|` exceeds `SCALE_NOISE` (0.0015), and part of a pan when its translation exceeds
`PAN_NOISE` (0.0015 of the frame width) with no scale change. A ramp counts as a zoom event only
when its total scale change is at least `MIN_EVENT_RATIO` (1.08×). A frame where the feature fit
fails is reported in the header line and counted as no motion.

Limits: it cannot tell a camera pan from the page scrolling, and the noise floors make short,
slow movements invisible. Compare two videos of similar content at similar resolution; treat a
difference under ~15% as noise.

## Baselines (2026-12-09)

Both CSVs are in `apps/kaipu-record/scripts/zoom-motion/baselines/`.

| Metric                       | Screenflare reference (75 s, 1280×720) | Kaipu zoom v3 export (first 150 s, 1920×1050) |
| ---------------------------- | -------------------------------------- | --------------------------------------------- |
| Zoom events per minute       | ~4                                     | ~4                                            |
| Zoom-in ramp, median         | 0.98 s, `peak_at` 0.53                 | 0.49 s, `peak_at` 0.46                        |
| Zoom-out ramp, median        | 0.77 s, `peak_at` 0.41                 | 0.55 s, `peak_at` 0.48                        |
| Zoom-in ratio, median        | 1.67×                                  | 1.34×                                         |
| Hold, median                 | 8.5 s                                  | 2.0 s                                         |
| Pan moves per second in hold | 1.20                                   | 0.06                                          |

The Kaipu export is the zoom v3 stack (top layer `feat/zoom-v3-07-editor-zoom-ux-and-presets`).
The source videos are not in the repository; the CSVs are the durable record.

## Targets for the next zoom round

Owner decisions of 2026-12-09, after watching both videos:

- **A zoom exists to show what the pointer points at:** a small zoom-in that follows the mouse.
  The camera must not sit still while zoomed in; the target is a `pan moves/s` in holds close to
  the reference (≥ 1.0), not ~0.
- **Scale 1.51×**, a middle point between today's v3 depth and the reference's 1.67×. Zoom v2
  zoomed far too deep; v3's depth and choice of where to zoom are right and stay.
- **Holds last seconds, not a pulse:** nearby zooms become one zoomed-in stretch instead of
  zooming out and back in.
- **Motion like a camera approaching:** zoom-in ramp near 1 s, zoom-out shorter and faster at the
  start (`peak_at` below 0.45). The v2 spring-like motion felt less forced than v3's symmetric
  curve.

Those targets are not met yet; a later plan turns them into its outcomes.
