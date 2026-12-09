---
title: "Zoom v3 — 02 intent-first auto-zoom detection"
description: "Redesign zoom detection so auto-zooms frame genuine click intent with preserved focus points, spatial-temporal merging, edge/stop-button filtering, drag suppression, and resolution-aware scale."
sidebar:
  order: 2
---

# Issue 02 — Intent-First Auto-Zoom Detection

> **Status: 🟢 Ready to validate (prod review pending) — implemented in this PR** · **Priority: P0** · **Depends on:** [01](/plans/zoom-v3/01-coupled-camera-kinematics/) · **Blocks:** 06, 07

## Problem & Evidence

Users routinely delete every auto-generated zoom before exporting because
`apps/kaipu-record/src/renderer/src/features/video-editor/zoom/detect-zoom-segments.ts` over-triggers
and discards spatial information:

1. **Passive dwells fire by default:** `ZOOM_DEFAULTS.sensitivity = 55` (`zoom-model.ts:44`) sits
   above `dwellSensitivityFloor = 40`, yielding `minDwellMs(55) = 2100 ms`. Pausing the mouse for
   2.1 seconds while explaining a slide, typing in an editor, or waiting for a page load triggers a
   random `1.6×` zoom (up to `8.8 s` long) on wherever the cursor happened to be parked.
2. **Spatial blind merging turns demos into endless 2× tunnels:** `merge()`
   (`detect-zoom-segments.ts:176-189`) fuses any two candidates whose gap is `≤ 1200 ms`
   **without checking distance**. Because `clickLeadMs = 400` and `clickHoldMs = 2000`, any two
   clicks up to **3.6 seconds apart on opposite corners of the monitor** fuse into a single
   continuous `2.0×` `follow` block — the video never breathes back to `1.0×` context.
3. **Click centroid is computed and thrown away:** `clusterClicks()` (`detect-zoom-segments.ts:146-147`)
   computes `(cluster.x, cluster.y)` and `detectZoomSegments()` drops it (`anchor: null`,
   `mode: "follow"`). The camera has no idea where the click occurred.
4. **No start/end edge filtering on clicks:** `edgeIgnoreMs = 1000` is applied only to dwells
   (`detect-zoom-segments.ts:216-217`), not clicks. Clicking into the app right after starting or
   clicking the **Stop Recording** button in the final second generates an embarrassing `2.0×` zoom
   into the Stop button at the end of the video.
5. **Drag gestures masquerade as clicks:** `click-hook.ts:72` listens only to `mousedown` and never
   records drag displacement or `mouseup`, so dragging a scrollbar, resizing a window, or selecting
   text triggers a sudden click zoom.
6. **Hardcoded `2.0×` scale ignores source resolution and cluster spread:** On Kaipu's default
   `1080p` recording, `2.0×` crops to `540p` (blurry), and a multi-click cluster spanning a dialog
   can be cropped too tightly.

## Target Design

### 1. Click-First Signal Philosophy (No Default Dwells)

Follow the Screenflare / Screen Studio principle: **deliberate clicks are the primary signal of
viewer intent; resting the mouse is not.**

- Raise `dwellSensitivityFloor` from `40` to **`80`** (default `sensitivity = 50` produces **zero
  dwell zooms**). Dwells remain available as an opt-in high-sensitivity fallback (e.g., for
  accessibility-less macOS takes where `clicksAvailable === false`, or power users who explicitly
  crank sensitivity ≥ 80).
- When `clicksAvailable === false`, keep auto-zoom conservative (only clean intentional pauses
  where the pointer arrives, stops `≥ 2.5 s`, and leaves — never a motionless cursor sitting idle
  from recording start/typing).

### 2. Preserve Spatial Focus & Bounding Box per Cluster

Upgrade `ClickCluster` to carry both the centroid and the bounding box of clicks in the cluster:

```ts
export interface ClickCluster {
  start: number; // ms
  end: number;   // ms
  x: number;     // centroid normalized 0..1
  y: number;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  count: number;
}
```

Store the cluster centroid in `ZoomSegment.anchor` even for `follow` segments (enabled by Issue 01),
so zoom-in aims straight at the clicked element from frame 1 instead of sampling a mid-flight cursor.

### 3. Spatial-Temporal Merge & Breathing Room

Replace time-only `merge()` with **spatially aware merging**:

- **Cluster radius:** `clusterRadius = 0.16` (16 % of display diagonal) with `clusterGapMs = 2200`
  so multi-step interactions inside the same panel/menu stay one cohesive zoom.
- **Merge rule:** Two candidates fuse **only if BOTH**:
  1. Time gap `c.start - last.end <= 900 ms`, **AND**
  2. Distance between their focus centroids `<= 0.24` (24 % of display diagonal).
- **Far jumps breathe:** If the user clicks top-left `(0.1, 0.1)` and 2.5 s later clicks
  bottom-right `(0.9, 0.9)`, they are **NOT merged** — the first segment closes cleanly before the
  second opens, giving the viewer a crisp zoom-out → zoom-in context reset (or if truly overlapping
  in time, a clean handoff rather than a 6-second seasick pan).
- **Tighter lead/hold calibrated to timeline-honest ramps (Issue 01):**
  - `clickLeadMs = 600` (so the `0.62 s` smooth zoom-in finishes **right as the click lands**,
    instead of arriving 450 ms late!).
  - `clickHoldMs = 1400` after the last click (plus `0.68 s` ramp-out inside the block → ~2.0 s
    total tail, leaving room to read the UI response without lingering forever).
  - Cap single auto-segment duration unless clicks keep arriving inside the cluster.

### 4. Edge & Control-Bar Click Filtering

Apply edge suppression to **clicks as well as dwells**:

- `clickStartIgnoreMs = 800`: ignore stray focus clicks during the first 0.8 s.
- `clickEndIgnoreMs = 1200`: ignore the final click when the user reaches for Stop Recording /
  menu bar tray icon.
- **Future-proof hook (optional metadata):** If `CursorTrack` records the control bar bounds (when
  visible on the captured display), filter any click landing inside the control bar rectangle.

### 5. Drag Suppression (Using Existing Pointer Samples — Zero Native Hook Changes Needed)

We do **not** need to modify `uiohook-napi` immediately to detect drags! For any `mousedown` at
time `c.t` and position `(c.x, c.y)`:

- Inspect cursor samples in `[c.t, c.t + 350 ms]`.
- Measure monotonic displacement while moving immediately after `mousedown`: if the pointer travels
  `> 0.12` of the display diagonal within `350 ms` of a single isolated click (with no subsequent
  click at the destination), classify it as a **drag / scroll / window-move** rather than a button
  click and suppress auto-zoom (unless it is part of a multi-click cluster).
- Optionally, follow up by adding `mouseup` to `click-hook.ts` to store `dragDistance` directly on
  `CursorClick` for 100 % exact drag detection.

### 6. Default Mode & Resolution-Aware Scale

- **Stable framing by default:**
  - Single-click or tight cluster (`bbox diag <= 0.08`): emit `mode: "fixed"` locked on
    `(cluster.x, cluster.y)` (zero camera drift when the user flicks the mouse aside after clicking!).
  - Wide multi-click cluster (`bbox diag > 0.08`): emit `mode: "follow"` with initial
    `anchor: { x: cluster.x, y: cluster.y }` so zoom-in targets the first action cleanly and pans
    gently only if the cursor leaves the wide `0.58` comfort zone from Issue 01.
- **Resolution-aware & bounding-box-aware auto scale:**
  Pass `sourceHeight` (from `track.display.height * track.display.scaleFactor` or decoded video
  height) into `detectZoomSegments`:

  ```ts
  const maxSharpScale = sourceHeight > 0
    ? Math.min(2.0, Math.max(1.35, sourceHeight / SHARP_WINDOW_MIN_HEIGHT))
    : 1.6;
  ```

  - On `1080p` (`1080 / 720 = 1.5`): default auto-zoom is **`1.5×`** (crisp, never triggers
    `isSoftZoom`!).
  - On `1440p` or Retina `2×` (`≥ 1440 / 720 = 2.0`): default auto-zoom is **`1.85×`** (Screenflare
    sweet spot — generous magnification while preserving surrounding UI context).
  - If the cluster bounding box needs extra room (`max(spanX, spanY) + 0.18 padding`), cap scale to
    `Math.min(targetScale, 1 / requiredSpan)` so every click in the cluster fits comfortably inside
    the frame.

### 7. Updated Sensitivity Curve (`0–100`, default `50`)

| Sensitivity | Clicks needed                                | Dwells                   | Target density                                    |
| ----------- | -------------------------------------------- | ------------------------ | ------------------------------------------------- |
| `0`         | Off (0 auto zooms)                           | Off                      | Manual only                                       |
| `1 – 29`    | Cluster ≥ 3 clicks                           | Off                      | Highlights only                                   |
| `30 – 49`   | Cluster ≥ 2 clicks                           | Off                      | Focused interactions                              |
| `50 – 79`   | Single clicks (drag-filtered, edge-filtered) | Off                      | **Default (`50`) — Screenflare-style click zoom** |
| `80 – 100`  | Single clicks                                | On (`2500 ms → 1200 ms`) | Aggressive / accessibility-less fallback          |

> Note: Making `sensitivity = 0` return `[]` gives users an intuitive "off" end on the slider as
> well (currently `sensitivity = 0` still generates zooms for 3-click clusters!).

## Files to Change

| File                                                                                         | Responsibility                                                                                                                                                                                                                  |
| -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/kaipu-record/src/renderer/src/features/video-editor/zoom/zoom-model.ts`                | Update `ZOOM_DEFAULTS.sensitivity = 50`, document resolution-aware default scale helper                                                                                                                                         |
| `apps/kaipu-record/src/renderer/src/features/video-editor/zoom/detect-zoom-segments.ts`      | Preserve centroid/bbox, spatial-temporal merge, click edge filtering, post-click drag heuristic, `fixed` vs `follow` selection, resolution-aware scale, `sensitivity === 0` returns `[]`, raise `dwellSensitivityFloor` to `80` |
| `apps/kaipu-record/src/renderer/src/features/video-editor/zoom/recording-zooms.ts`           | Thread `sourceHeight` (optional, defaults from `track.display`) into `detectZoomSegments`                                                                                                                                       |
| `apps/kaipu-record/src/renderer/src/features/video-editor/zoom/detect-zoom-segments.test.ts` | Comprehensive tests for spatial merge, Stop-button suppression, drag suppression, default dwell off, resolution-aware scale, `sensitivity = 0`                                                                                  |
| `apps/kaipu-record/src/renderer/src/features/video-editor/initial-zooms.ts`                  | Pass recording height when available                                                                                                                                                                                            |

## Edge Cases & Risks

- **Recordings with `clicksAvailable === false` (macOS without Accessibility):** At default
  `sensitivity = 50`, zero zooms will be proposed instead of random dwell zooms. The Detection panel
  already renders `clicksUnavailableHint` explaining why clicks were not captured — this is strictly
  better than polluting the take with false-positive zooms on parked cursors.
- **Rapid consecutive clicks in opposite corners (e.g., clicking a sidebar item then a top-right
  Save button 1.5 s later):** Unmerged segments may overlap if `clickLeadMs + clickHoldMs > 1.5 s`.
  Resolve overlap deterministically by trimming the earlier segment's `end` to the midpoint (or
  `next.start`) while enforcing `ZOOM_LIMITS.minSeconds`, letting Issue 01's adjacent-segment
  handoff smoothly glide between the two anchors.
- **Manual edits preserved:** `replaceAutoSegments` contract (`origin: "manual"` always wins, never
  reuses ids) remains untouched.

## Acceptance Criteria & Verification

1. **Zero Stop-button zooms:** A click within the last `1200 ms` of a recording produces no auto
   segment.
2. **Zero passive speaking/typing zooms at default sensitivity (`50`):** A 30 s recording with 0
   clicks and multiple 4 s mouse pauses produces `0` zooms at `sensitivity = 50` and produces dwells
   only at `sensitivity >= 80`.
3. **Spatial breathing:** Two clicks `3.0 s` apart at `(0.1, 0.1)` and `(0.9, 0.9)` produce **two
   separate segments** (returning to `1.0×` in between), not one fused block.
4. **Zoom lands on click:** For a single click at `t = 5.0 s` at `(0.85, 0.15)`, the generated
   segment has `anchor: { x: 0.85, y: 0.15 }`, `mode: "fixed"`, and `start ≈ 4.4 s` so the Issue 01
   `0.62 s` ramp finishes right at `t = 5.0 s`.
5. **Sharpness by default:** On a `1080p` recording, auto-zoom scale is `≤ 1.5×` (`isSoftZoom` is
   `false`). On a `1440p` / `2160p` recording, auto-zoom scale is `1.85×` (`isSoftZoom` is `false`).
6. **Calibration fixture test:** Run against real recordings (`real-screen-2026-09-22.cursor.json`
   plus a new click-heavy calibration fixture) and verify segment count, coverage (`< 45 %` on a
   normal demo), and visual review.

## Non-Goals

- Adding keyboard/scroll global hooks (privacy policy in `click-hook.ts:12-14` forbids keyboard
  capture).
- ML/OCR-based UI element bounding box detection (future enhancement; click clustering + bbox
  covers 95 % of cases with zero runtime overhead).
