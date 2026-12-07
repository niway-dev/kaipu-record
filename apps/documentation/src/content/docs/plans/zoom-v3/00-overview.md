---
title: "Zoom v3 — 00 architecture audit & execution roadmap"
description: "End-to-end audit of Kaipu's video zoom pipeline against Screenflare / Screen Studio quality, root causes with code evidence, and the seven ordered architectural issues required to ship export-ready zooms."
sidebar:
  order: 0
---

# Zoom v3 — Architecture Audit & Execution Roadmap

> **Status: 🔵 Proposed** (2026-12-07). Design RFC for replacing Kaipu's v2 zoom pipeline with a
> production-grade, Apple / Screenflare-caliber camera system. Each issue below (`01`–`07`) is a
> self-contained architectural specification ready to become a Linear ticket and an independent PR.

## Goal

A finished recording opened in Kaipu's video editor must be **export-ready with zero manual zoom
cleanup**:

1. **Intentional framing:** Zooms trigger only on genuine focal moments (never random pauses,
   never the Stop button, never fusing opposite corners of the screen into one endless 2× block).
2. **Optical kinematics:** Camera movement accelerates smoothly, travels in a straight perceptual
   line to the target, never collides with viewport clamps, and settles cleanly inside the
   timeline block `[start, end]`.
3. **Butter-smooth output:** Preview and MP4 export render at constant visual cadence even over
   static VFR screens, without 24 fps pulldown judder, softness from 1080p→540p upscaling, or
   strobing UI edges.
4. **Effortless override:** When a user wants to tweak a zoom, they see the actual zoomed picture
   live, pick a calibrated motion preset, or dismiss all auto-zooms in one click.

## Audit Findings (Why v2 Feels Broken Today)

Every failure below was verified directly against `main` (`apps/kaipu-record`) and reproduced with
deterministic simulations of `detectZoomSegments` and `buildCameraPath`:

| #   | Finding                                                                                                                                                                                                                                                           | Severity | Evidence in code                                                                                    | Solved in                                                                                              |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| F1  | **Double anticipation + discarded click centroid.** Detector drops `(cluster.x, cluster.y)` and opens 400 ms early; camera adds 200 ms lookahead → samples pointer mid-flight 400 ms before click, steering the wrong way first.                                  | Critical | `detect-zoom-segments.ts:146-210`, `camera-path.ts:175, 196-203`                                    | [01](/plans/zoom-v3/01-coupled-camera-kinematics/), [02](/plans/zoom-v3/02-smart-auto-zoom-detection/) |
| F2  | **Zoom-out clamp collision (`C⁰` velocity kink).** `tx, ty` never return to `(0.5, 0.5)` when a segment ends; `cx` freezes for ~450 ms while `scale` drops, then hits the clamp wall and slides sideways.                                                         | Critical | `camera-path.ts:186-218, 235-243`                                                                   | [01](/plans/zoom-v3/01-coupled-camera-kinematics/)                                                     |
| F3  | **No ease-in, linear scale, 1.13 s asymptotic tail.** Critically damped spring starts with max acceleration at frame 1, scales linearly instead of logarithmically, and creeps past `segment.end` for >1 s.                                                       | Critical | `camera-path.ts:25-30, 60-71, 221-228`                                                              | [01](/plans/zoom-v3/01-coupled-camera-kinematics/)                                                     |
| F4  | **Aggressive default detection.** Dwells fire at default `sensitivity = 55` (every 2.1 s speaking/typing pause); every single click opens 2.0× `follow`; `merge()` fuses opposite corners up to 3.6 s apart; clicks lack `edgeIgnoreMs` (zooms onto Stop button). | Critical | `detect-zoom-segments.ts:22-44, 176-225`, `zoom-model.ts:44`                                        | [02](/plans/zoom-v3/02-smart-auto-zoom-detection/)                                                     |
| F5  | **VFR freeze during zoom transitions.** Export `fillUntil` only synthesizes frames for webcam or floating images — never for camera/cursor motion. Preview `rVFC` stalls over static screens too.                                                                 | Critical | `export-clip-frames.ts:83-118`, `use-video-frame-clock.ts:44-49`                                    | [03](/plans/zoom-v3/03-vfr-animation-frame-synthesis/)                                                 |
| F6  | **24 fps pulldown judder & 540p softness trap.** Default `balanced` export caps at 24 fps (dropping 1 in 5 of 30 fps); default 1080p capture + 2.0× auto-zoom crops to 540p, triggering Kaipu's own `isSoftZoom` warning.                                         | High     | `export-presets.ts:137-146`, `frame-rate-cap.ts`, `recording-quality.ts:141`, `zoom-model.ts:50-55` | [04](/plans/zoom-v3/04-smooth-export-cadence-and-hi-res-capture/)                                      |
| F7  | **Zero motion blur & GPU layer pop.** Digital scaling of 1 px UI text without velocity-based motion blur strobes; toggling `transform = ""` at `scale < 1.001` pops subpixel sharpness in preview.                                                                | High     | `compose-output-frame.ts:405-413`, `use-camera-preview.ts:26`                                       | [05](/plans/zoom-v3/05-velocity-motion-blur/)                                                          |
| F8  | **Cursor/camera stream desync & multi-monitor edge pull.** Cursor uses zero-phase filter (`tau = 100 ms`), camera reads raw cursor `+200 ms` and clamps off-display pointers to `0..1`; clicks detach from smoothed arrow tip.                                    | Medium   | `cursor-model.ts:93-173`, `camera-path.ts:196-199`                                                  | [06](/plans/zoom-v3/06-unified-cursor-camera-stream/)                                                  |
| F9  | **Blind zoom editing & cryptic controls.** Selecting a zoom disables the zoomed preview; timeline `[start, end]` disagrees with the actual animation; `Smoothness 0–100` hides calibrated motion feel; no one-click clear.                                        | Medium   | `video-editor-page.tsx:2230-2245`, `zoom-inspector.tsx`, `camera-box.tsx`                           | [07](/plans/zoom-v3/07-editor-zoom-ux-and-presets/)                                                    |

## Dependency Graph & Execution Sequence

Every issue is designed to ship as an independent, additive PR. P0 issues fix the core defects
that currently force users to delete zooms; P1 delivers the optical "Apple / Screenflare" polish;
P2 aligns the editor UX with the new camera model.

```mermaid
flowchart LR
  I1["01 Coupled Camera Kinematics\n(P0)"]
  I2["02 Smart Auto-Zoom Detection\n(P0)"]
  I3["03 VFR Frame Synthesis\n(P0)"]
  I4["04 Smooth Export Cadence & Hi-Res\n(P1)"]
  I5["05 Velocity Motion Blur\n(P1)"]
  I6["06 Unified Cursor & Camera Stream\n(P1)"]
  I7["07 Editor Zoom UX & Presets\n(P2)"]

  I1 --> I2
  I1 --> I3
  I3 --> I4
  I1 --> I5
  I3 --> I5
  I1 --> I6
  I2 --> I6
  I1 --> I7
  I2 --> I7
```

## Issue Order

| Order | Priority | Document                                                                                                   | Scope                                                                                                                                                 | Key Risk / Invariant                                                       |
| ----- | -------- | ---------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| 01    | **P0**   | [01 — Coupled optical camera kinematics](/plans/zoom-v3/01-coupled-camera-kinematics/)                     | New `camera-path.ts` math, log-scale interpolation, timeline-honest ramps, additive `ZoomSegment` fields, `ZOOM_COMPOSE_REVISION`                     | Preview/export parity, `session.ts` v1 compatibility, worker-bundle purity |
| 02    | **P0**   | [02 — Intent-first auto-zoom detection](/plans/zoom-v3/02-smart-auto-zoom-detection/)                      | Click-first clustering with preserved centroid & bounding box, spatial-temporal merge, click edge filtering, drag suppression, resolution-aware scale | Must remain deterministic; never overwrite `origin: "manual"` segments     |
| 03    | **P0**   | [03 — VFR animation frame synthesis](/plans/zoom-v3/03-vfr-animation-frame-synthesis/)                     | Export gap fill driven by camera & cursor motion, `rAF` preview clock during active animation, updated `maximumPacketCount` estimation                | Monotonic `prevOutTs`, zero regression on static unzoomed takes            |
| 04    | **P1**   | [04 — Smooth export cadence & hi-res capture](/plans/zoom-v3/04-smooth-export-cadence-and-hi-res-capture/) | Eliminate 24 fps pulldown judder for animated exports, HiDPI-aware default capture cap (1440p on Retina), safe auto-scale floor                       | Export file-size budget (GitHub 100 MB tier) and hardware encoder limits   |
| 05    | **P1**   | [05 — Velocity-proportional motion blur](/plans/zoom-v3/05-velocity-motion-blur/)                          | Camera velocity vectors in `CameraPath`, radial+directional blur pass in `compose-output-frame.ts`, GPU-promoted preview layer                        | Zero blur at rest (text stays razor-sharp); bounded export time budget     |
| 06    | **P1**   | [06 — Unified cursor-camera stream](/plans/zoom-v3/06-unified-cursor-camera-stream/)                       | Shared zero-phase smoothed trajectory, click-pinned cursor interpolation, off-display ignore in camera, calibrated cursor sizing                      | Privacy invariant (redactions still hide pointer + click ripples)          |
| 07    | **P2**   | [07 — Editor zoom UX & motion presets](/plans/zoom-v3/07-editor-zoom-ux-and-presets/)                      | Live-zoomed editing preview, calibrated motion presets (`Quick` / `Smooth` / `Cinematic`), timeline ramp indicators, one-click clear/toggle           | `ui-map.ts` + `ui-catalog` coverage, EN/ES i18n parity                     |

## Cross-Cutting Architectural Invariants

Every implementation PR in this series must preserve these repository invariants:

1. **Single simulated path (`Preview === Export`):** Preview, MP4 export, GIF export, and still
   capture must all read from the exact same pure `CameraPath` simulation.
2. **Worker-bundle purity:** `zoom-model.ts`, `camera-path.ts`, `compose-frame.ts`,
   `compose-output-frame.ts`, and `export-clip-frames.ts` must never import DOM or React modules.
3. **Additive session persistence (`version: 1`):** New `ZoomSegment` fields (`easing`,
   `focusPoint`, `followRadius`) are optional on parse with deterministic defaults in `session.ts`,
   so existing saved sessions open cleanly and older builds do not break.
4. **Export reuse invalidation:** Any PR that changes rendered zoom pixels (`01`, `03`, `04`,
   `05`, `06`) must bump a `ZOOM_COMPOSE_REVISION` tag in `export-reuse.ts` (for scenes with
   `zoomSegments.length > 0`) so stale pre-v3 exports are never falsely reused.
5. **No shared hand-kept indexes:** Starlight autogenerates navigation from `plans/zoom-v3/` via
   frontmatter `sidebar.order`.
