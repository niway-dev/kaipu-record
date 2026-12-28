---
title: "Zoom v3 — 03 VFR animation frame synthesis"
description: "Eliminate frozen and choppy zooms over static screens by driving export frame synthesis and preview animation clock from camera and cursor motion, not only from decoded screen frames."
sidebar:
  order: 3
---

# Issue 03 — VFR Animation Frame Synthesis (Export & Preview)

> **Status: 🟢 Ready to validate (prod review pending)** · **Priority: P0** · **Depends on:** [01](/plans/zoom-v3/01-coupled-camera-kinematics/) · **Blocks:** 04, 05

## Problem & Evidence

Screen capture on macOS (ScreenCaptureKit), Windows (WGC), and Chromium desktop capture is
**change-driven Variable Frame Rate (VFR)**: when pixels on the screen do not change, the encoder
emits zero frames for hundreds of milliseconds or even multiple seconds.

This creates a catastrophic visual defect in both export and preview whenever a zoom animates over
a still screen (which happens on **almost every click hold, dwell, and zoom-out**):

1. **Export freezes zooms whenever there is no webcam:**
   Look at `apps/kaipu-record/src/renderer/src/features/video-editor/export/export-clip-frames.ts:83-85`:
   ```ts
   const fillUntil = async (nextFrame: number): Promise<void> => {
     if (!held || ((!webcamCursor || !layer) && !floatingLive)) return;
   ```
   `fillUntil` only synthesizes intermediate frames over a still screen when a **webcam layer** or
   a **floating image** is active! It never asks whether the **camera path** (`cameraPath`) is
   moving or whether the **editable cursor / click ripple** is animating.
   - Result: on a normal screen-only recording, a `0.65 s` zoom-out over a static screen might only
     have 1 or 2 decoded screen frames (e.g., a blinking text caret), turning a smooth curve into a
     **2 fps slideshow** or a hard teleport!
   - Even _with_ a webcam, `fillWebcamGap` (`webcam-lockstep.ts:193`) skips emission if
     `due === face && !moving && !settling && !isLive && !wasLive`, and `fillFps` is capped at
     `WEBCAM_FPS` (30 fps), not the smooth camera animation rate.
2. **Preview stalls on VFR gaps:**
   `use-video-frame-clock.ts:44-49` drives `useCameraPreview` and `CursorLayer` via
   `requestVideoFrameCallback` + `timeupdate` (~4 Hz). When the `<video>` element sits on a held
   VFR frame during playback, `rVFC` does **not** fire until the next encoded screen frame arrives,
   causing the preview zoom and cursor overlay to freeze and jump between `timeupdate` ticks!

## Root Cause

The export loop and preview clock assume **screen pixel updates are the sole clock of visual change**.
Once post-process camera transforms and vector cursor overlays exist, **composed visual change** is
the union of four independent animation sources:

```text
Animated(t) = ScreenFrame(t) || CameraMoving(t) || CursorAnimating(t) || WebcamOrFloating(t)
```

## Target Architecture

### 1. Pure Motion Predicates (Worker-Safe)

Add two tiny O(1) pure helpers usable by both the export worker and preview:

1. **In `camera-path.ts`:**

   ```ts
   /** True when camera position or scale changes across [t - dt, t + dt] above visible threshold. */
   export function isCameraMovingAt(path: CameraPath, t: number): boolean
   ```

   Specifically, compare `cameraAt(path, t - 1/path.fps)` and `cameraAt(path, t + 1/path.fps)`:
   return `true` if `|Δscale| > 1e-4` OR `|Δcx| > 1e-4` OR `|Δcy| > 1e-4`.
   Because Issue 01 guarantees exact rest outside segments and constant plateaus during `fixed`
   holds, `isCameraMovingAt` returns **`false`** on static holds and unzoomed stretches — adding
   **zero extra frames** when the camera is still!

2. **In `cursor-model.ts`:**
   ```ts
   /** True when the overlaid pointer moves, bounces, or has an active click ripple at sourceSeconds. */
   export function isCursorAnimatingAt(
     prepared: PreparedCursor,
     sourceSeconds: number,
   ): boolean
   ```
   Returns `true` if a click ripple/bounce is active (`age < 500 ms`) or the smoothed pointer moved
   `> 0.01 px` relative to the previous refresh step (1/60 s), so a slow creep still counts as motion.

### 2. Generalize Gap-Fill in `export-clip-frames.ts` & `webcam-lockstep.ts`

Extend `exportClipFrames` (and `fillWebcamGap`, or rename to `fillGap` keeping backwards-compatible
exports):

- Add optional predicate to `ClipFramesOptions`:
  ```ts
  /** True when post-process layers (zoom camera or vector cursor) animate at source time `t`. */
  motionLive?: (sourceTime: number) => boolean;
  /** Cadence (fps) for synthesized animation frames (e.g., 60 fps or target preset cap). */
  animationFps?: number;
  ```
- Update `fillUntil` guard:
  ```ts
  if (!held || ((!webcamCursor || !layer) && !floatingLive && !motionLive)) return;
  ```
- Inside `fillWebcamGap` (`webcam-lockstep.ts:191-200`):
  - Track `wasMotion` alongside `wasLive` so the **first settled frame** after a zoom or click
    ripple ends is always emitted (preventing a zoom from stopping at `1.008×` on a held frame!).
  - Emit a synthesized frame at cadence `fillFps` whenever `isMotion || wasMotion` is true, calling
    `compose.clip(frame.canvas, frame.timestamp, frame.duration, outTs, webcamArg, t)` — note that
    `compose-output-frame.ts:471` **already supports `cameraTs = t` separately from `sourceTs`**,
    so redactions remain pinned to the held screen frame while the zoom crop and cursor animate
    smoothly!
- **Packet budget (`export-worker.ts:302-310` & `export-presets.ts`):**
  Update `packetCountsFor` so `maximumPacketCount` accounts for synthesized animation frames when
  `plan.hasZoom || msg.cursor !== null`, preventing `fastStart: 'reserve'` overflow retries on
  zoom-heavy exports.

### 3. 60 fps Preview Animation Loop (`use-video-frame-clock.ts`)

Upgrade `useVideoFrameClock` so preview playback stays silky smooth during VFR static stretches:

- **While paused / scrubbing:** keep exact event-driven `seeked` / `timeupdate` / `trigger` updates
  (zero idle CPU usage!).
- **While playing (`!video.paused && !video.ended`):**
  - Keep `requestVideoFrameCallback` to latch the exact decoded `mediaTime` on every real frame
    change (preserving zero-frame-lag privacy redactions!).
  - Run a lightweight `requestAnimationFrame` loop **only while playing** (stopped immediately on
    `pause` / `ended` / unmount) that advances the camera & cursor using `video.currentTime`
    whenever `rVFC` hasn't fired on the current display refresh — giving native 60/120 Hz camera
    and cursor animation over static VFR segments!
  - Guard against backward jitter: clamp interpolated playback time monotonically within a clip
    (reset on `seeked` or active recording switch).
- **Keep privacy redactions rock-solid:** `RedactionLayer` continues reacting on every tick and
  checks interval overlap against the displayed frame timestamp so a redaction never flashes open
  early.

### 4. Export Reuse Invalidation

Bump `ZOOM_COMPOSE_REVISION` (from Issue 01, or `"zoom3-vfr"` if shipped after Issue 01) in
`export-reuse.ts` so exports that suffered VFR zoom freezes are not reused.

## Files to Change

| File                                                                                         | Responsibility                                                                                                                       |
| -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `apps/kaipu-record/src/renderer/src/features/video-editor/zoom/camera-path.ts`               | Export `isCameraMovingAt(path, t)`                                                                                                   |
| `apps/kaipu-record/src/renderer/src/features/video-editor/cursor/cursor-model.ts`            | Export `isCursorAnimatingAt` helper                                                                                                  |
| `apps/kaipu-record/src/renderer/src/features/video-editor/export/webcam-lockstep.ts`         | Support `motion?(sourceTime: number): boolean` + `wasMotion` settling emit                                                           |
| `apps/kaipu-record/src/renderer/src/features/video-editor/export/export-clip-frames.ts`      | Accept `motionLive` and `animationFps`, trigger `fillUntil` even without webcam/floating                                             |
| `apps/kaipu-record/src/renderer/src/features/video-editor/export/export-worker.ts`           | Wire `motionLive` from `msg.camera` & `msg.cursor`, pick `animationFps`, update `packetCountsFor`                                    |
| `apps/kaipu-record/src/renderer/src/features/video-editor/use-video-frame-clock.ts`          | Add play-only `rAF` tick alongside `rVFC` so static VFR playback animates at display refresh rate                                    |
| `apps/kaipu-record/src/renderer/src/features/video-editor/export/export-clip-frames.test.ts` | Unit tests: static 1-frame 5 s clip with a 1 s zoom emits smooth frames during ramp & settles, emits 0 extra frames during flat rest |
| `apps/kaipu-record/src/renderer/src/features/video-editor/use-video-frame-clock.test.ts`     | Verify `rAF` runs only while playing and stops cleanly on pause/unmount                                                              |

## Edge Cases & Risks

- **File size & encode speed on static takes:** Because `isCameraMovingAt` is `false` during unzoomed
  stretches and `fixed` zoom plateaus, static parts of a tutorial remain VFR (1 frame per multi-second
  stretch), keeping file sizes tiny! Extra frames are emitted **only** during the ~0.6 s zoom ramps,
  active pans, and 0.5 s click ripples.
- **Last frame of a clip:** `fillUntil(segment.sourceEnd)` already fills up to the clip end;
  `gapEnd - t` duration ensures the last synthesized frame reaches `segment.sourceEnd` cleanly.
- **Multi-recording joins (features/video-editor-timeline):** `cameraTs` is in axis seconds (`t`), matching how
  `export-clip-frames.ts` already invokes `compose.clip`.
- **High-refresh-rate displays in preview (120 Hz ProMotion):** `rAF` calls `cameraAt(path, t)`
  (3 float lerps, `< 0.01 ms`), writing directly to `el.style.transform` without React re-renders.

## Acceptance Criteria & Verification

1. **Static-screen zoom export test:** Given a clip with only 2 screen frames (`t = 0 s` and
   `t = 5 s`), no webcam, no floating images, and a zoom segment `[1.0, 3.0]`, `exportClipFrames`
   emits continuous frames across `[1.0, 1.62]` (ramp-in) and `[2.32, 3.0]` (ramp-out) plus the
   exact settled frame, and emits **zero** filler frames in `[0, 1.0)` and `(3.0, 5.0)`.
2. **Monotonic timestamps:** `outTs` strictly increases across every emitted frame and cut boundary.
3. **Preview smoothness:** Playing a VFR recording with a zoom over a motionless desktop animates
   at display refresh rate (60/120 fps) instead of stalling until `timeupdate`.
4. **Idle CPU:** Paused preview cancels `rAF` completely (0 callbacks/sec).
5. **Fast-start reserve:** Exporting a 2-minute VFR recording with 15 zooms succeeds on the first
   attempt without hitting `PACKET_RESERVE_ERROR`.

## Non-Goals

- Changing export preset fps caps (handled in Issue 04).
- Adding motion blur to synthesized frames (handled in Issue 05).
