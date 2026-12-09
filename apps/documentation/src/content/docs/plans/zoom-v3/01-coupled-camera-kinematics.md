---
title: "Zoom v3 — 01 coupled optical camera kinematics"
description: "Replace uncoupled critically damped springs with coupled log-scale optical kinematics, timeline-honest zoom-in/zoom-out ramps, explicit center return, and output-only viewport clamping."
sidebar:
  order: 1
---

# Issue 01 — Coupled Optical Camera Kinematics

> **Status: 🟢 Ready to validate (prod review pending) — implemented in this PR** · **Priority: P0** · **Depends on:** None · **Blocks:** 02, 03, 05, 06, 07

## Problem & Evidence

The current camera simulator in
`apps/kaipu-record/src/renderer/src/features/video-editor/zoom/camera-path.ts` produces four
measurable motion defects that make every zoom feel jarring and uncalibrated:

1. **Zoom-out clamp collision (`C⁰` velocity kink):** When a segment ends (`seg === null`),
   `camera-path.ts:186-218` never resets `(tx, ty)` back to `(0.5, 0.5)`. For a fixed zoom at
   `(0.40, 0.40)` scaling out from `2.0× → 1.0×` at default `smoothing = 70`:
   - `t = 4.00 s → 4.43 s`: `scale` drops from `2.00×` to `1.27×` while `cx` stays frozen at
     `0.4000`.
   - `t = 4.45 s`: `half = 0.5 / scale` reaches `0.4008`, colliding with `cx` and mechanically
     bulldozing it along the viewport edge (`0.4008 → 0.4433 → 0.4700 → 0.499`).
   - Visually, the camera zooms straight out toward a corner, bumps into the screen border, and
     slides sideways into place.
2. **State-velocity destruction on edge zoom-in:** Lines `235-243` clamp `(cx, cy)` _and_ zero
   `(vx, vy)` inside the simulation loop on every step. When zooming toward any UI near an edge
   (menu bar, sidebar, dock, toolbar), `cx` hits `half = 0.5 / s` on every frame and zeroes `vx`,
   coupling pan hyperbolically to `0.5 / s(t)` instead of easing smoothly.
3. **No ease-in, linear scale, and 1.13 s asymptotic crawl:** `springStep` (`camera-path.ts:60-71`)
   is a critically damped spring from rest, which has peak acceleration at `t = 0` (abrupt start)
   and an exponential tail that takes **1.13 s** to reach 99 % at `smoothing = 70` — bleeding over
   a second past `segment.end`. Scaling linearly in `s` (`1.0 → 2.0`) also moves faster
   perceptually at low magnification than high magnification.
4. **Double anticipation & timeline dishonesty:** Lookahead (`CAMERA.lookaheadSeconds = 0.2`) opens
   every segment 200 ms before `segment.start`, while zoom-out happens entirely _after_
   `segment.end`. Combined with `DETECTION.clickLeadMs = 400`, a `follow` segment starts steering
   toward wherever the cursor was **400 ms before the click** (mid-flight), turning the wrong way
   before whipping back toward the clicked button.

## Root Cause

Treating a screen-recording camera as **three independent unbounded springs (`cx`, `cy`, `s`)
fighting a hard rectangular clamp** is the wrong mathematical model:

- Optical zoom-in and zoom-out are **coupled transforms**: the camera's focal point `(fx, fy)`
  should remain visually stationary on screen as magnification ramps smoothly between `1×` and
  `S` (the "anchor-invariant zoom" principle used by Apple Keynote Magic Move, Screen Studio, and
  Screenflare).
- Boundary clamping is a **projection constraint of the visible window**, not a physical brick wall
  that kills spring momentum.
- A timeline block `[start, end]` must be **self-contained**: outside `[start, end]` the camera
  must be at exact rest `(0.5, 0.5, 1.0)` (unless adjacent segments hand off directly).

## Target Architecture & Mathematics

### 1. Segment Schema Extension (`zoom-model.ts` & `session.ts`)

Extend `ZoomSegment` additively (backwards-compatible with `session.ts` `version: 1`):

```ts
export type ZoomMotionPreset = "quick" | "smooth" | "cinematic";

export interface ZoomSegment {
  id: string;
  start: number;
  end: number;
  scale: number;
  mode: ZoomMode; // "follow" | "fixed"
  /**
   * For "fixed": locked focus point.
   * For "follow": optional initial focus point (e.g., detected click/cluster centroid)
   * so zoom-in aims directly at the action instead of sampling a mid-flight pointer.
   */
  anchor: { x: number; y: number } | null;
  /** Legacy 0–100 slider kept for session compat; mapped when `preset` is absent. */
  smoothing: number;
  /** Optional calibrated motion profile (defaults to "smooth" when absent). */
  preset?: ZoomMotionPreset;
  origin: "auto" | "manual";
  trigger: "click" | "dwell" | null;
}
```

### 2. Calibrated Motion Profiles (Timeline-Honest Ramps)

Each motion preset defines bounded ramp durations (`rampInSec`, `rampOutSec`), an S-curve easing
function (zero initial velocity, zero final velocity, smooth jerk), and follow-pan damping:

| Preset      | `rampInSec` | `rampOutSec` | Easing curve (zoom in/out)                             | Follow pan ω (s⁻¹) | Deadzone (half-window share) |
| ----------- | ----------- | ------------ | ------------------------------------------------------ | ------------------ | ---------------------------- |
| `quick`     | `0.42 s`    | `0.45 s`     | Quintic ease-in-out / `cubic-bezier(0.32, 0.72, 0, 1)` | `7.5`              | `0.50`                       |
| `smooth`    | `0.62 s`    | `0.68 s`     | Quintic S-curve (`6u⁵ - 15u⁴ + 10u³`)                  | `4.5`              | `0.58`                       |
| `cinematic` | `0.88 s`    | `0.95 s`     | Soft quintic S-curve                                   | `3.0`              | `0.65`                       |

**Short-segment clamping:** If a segment's duration `D = end - start` is shorter than
`rampInSec + rampOutSec`, scale both ramps proportionally so `rampIn + rampOut <= D * 0.85`,
preserving at least a 15 % plateau at full magnification and guaranteeing exact rest at `start` and
`end`.

**Adjacent / chained segments:** If two segments sit within `0.15 s` of each other (or touch
edge-to-edge), cross-fade smoothly from the first segment's `(scale, focus)` directly into the
second segment's `(scale, focus)` instead of bouncing through `1.0×`. The hand-off spans from the
first segment's ramp-out start to the second's ramp-in end; scale (in log space) and lean
cross-fade along one curve.

### 3. Coupled Optical Projection (Log-Scale + Anchor-Invariant Center)

At every simulation step `t` inside a segment `[start, end]`:

1. **Envelope progress `u(t) ∈ [0, 1]`:**
   - Ramp in (`t ∈ [start, start + rIn]`): `u = E((t - start) / rIn)`
   - Plateau (`t ∈ [start + rIn, end - rOut]`): `u = 1`
   - Ramp out (`t ∈ [end - rOut, end]`): `u = 1 - E((t - (end - rOut)) / rOut)`
   - Outside any segment: `u = 0`.

2. **Logarithmic scale interpolation:**

   ```text
   scale(t) = exp(u(t) * ln(S_target)) = S_target ^ u(t)
   ```

   This ensures equal visual magnification speed per millisecond across the entire zoom range
   (`1.0× → 1.41×` takes the same perceptual time as `1.41× → 2.0×`).

3. **Coupled, clamp-free center projection:**
   Let `(fx*(t), fy*(t))` be the clamped full-zoom center for the segment's target point at target
   scale `S_target`:

   ```text
   fx*(t) = clamp(fx(t), 0.5 / S_target, 1 - 0.5 / S_target)
   fy*(t) = clamp(fy(t), 0.5 / S_target, 1 - 0.5 / S_target)
   ```

   Then derive the viewport center **directly** from the exact same optical weight `w(t)`:

   ```text
   w(t)  = (1 - 1 / scale(t)) / (1 - 1 / S_target)   ∈ [0, 1]
   cx(t) = 0.5 + w(t) * (fx*(t) - 0.5)
   cy(t) = 0.5 + w(t) * (fy*(t) - 0.5)
   ```

   **Why this formula eliminates clamp collisions (proof):**
   Because `fx* ∈ [0.5 / S, 1 - 0.5 / S]`, we have `|fx* - 0.5| <= 0.5 * (1 - 1 / S)`.
   Multiplying by `w(t)` yields:

   ```text
   |cx(t) - 0.5| <= 0.5 * (1 - 1 / scale(t)) = 0.5 - 0.5 / scale(t)
   ```

   **Therefore `cx(t) ∈ [0.5 / scale(t), 1 - 0.5 / scale(t)]` is mathematically guaranteed at
   EVERY instant `t` without ever hitting a clamp wall, without zeroing velocity, and with
   `C²`-continuous acceleration into and out of corners.**

   Furthermore, as `scale(t)` moves between `1` and `S`, the screen-space position of the target
   focus travels along a **perfectly straight line** (zero curved drift) and returns concentrically
   to `(0.5, 0.5)` on zoom-out.

4. **Follow-mode target evolution (`fx(t), fy(t)`):**
   - On segment entry: initialize `(fx, fy)` to `seg.anchor` when present (e.g., detected click
     centroid from Issue 02), else sample the cursor at `seg.start + rampInSec * 0.5` (never
     mid-flight before the segment).
   - While inside the segment plateau (`mode === "follow"`): apply a **wide comfort deadzone**
     (`0.55–0.65` of visible half-window) around `(fx, fy)` and a critically damped pan spring on
     `(fx, fy)` **before** the coupled projection above (so pan inertia is never destroyed by
     viewport edges). Ignore off-display samples (`!isOnDisplay(p)`).
   - During the zoom-out ramp (`t > end - rampOutSec`): freeze `(fx, fy)` so the camera never
     chases a fleeing mouse while zooming back out to `1.0×`.

### 4. Velocity Metadata for Downstream Consumers (Issues 03 & 05)

Extend `CameraPath` with optional or computed per-frame velocity helpers (or derive finite
differences cleanly in `cameraVelocityAt(path, t)`):

```ts
export interface CameraVelocity {
  /** Normalized screen-units per second. */
  vx: number;
  vy: number;
  /** Fractional magnification rate per second: d(ln scale)/dt. */
  vLogScale: number;
}
```

Computing `cameraVelocityAt(path, t)` from `path.cx`, `path.cy`, `path.scale` keeps `CameraPath`
memory footprint and Worker transfer messages unchanged (`3 × Float32Array`).

### 5. Incremental Rebuild & Export Reuse

- `rebuildCameraPath` keeps its checkpoint/splice design, now even cleaner because every rest gap
  outside `[start, end]` is **guaranteed exact rest** `(0.5, 0.5, 1.0)` at `i = ceil(end * fps)` —
  no waiting 1.13 s for float64 denormals to settle! Rest resets all simulation state, so a rest run
  needs no carried state to splice: once the new path reaches a rest run the old path also had, the
  old tail is the new tail. Any change to `simulate` must keep every piece of state reset at rest.
- Add `ZOOM_COMPOSE_REVISION = "zoom3"` in `export-reuse.ts` (included in `editFingerprint`
  whenever `scene.zoomSegments.length > 0`) so pre-v3 exports are never falsely reused. Bump it
  whenever a zoom's rendered pixels change; a scene without zooms is not tagged, so its old
  exports stay reusable.

## Files to Change

| File                                                                                            | Responsibility                                                                                                                                                                |
| ----------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/kaipu-record/src/renderer/src/features/video-editor/zoom/zoom-model.ts`                   | Add `ZoomMotionPreset`, optional `preset` field, preset timing constants                                                                                                      |
| `apps/kaipu-record/src/renderer/src/features/video-editor/zoom/camera-path.ts`                  | Replace spring-on-state with coupled log-scale optical projection, timeline-honest ramps, deadzone on focus target, off-display guard, `cameraVelocityAt`, `isCameraMovingAt` |
| `apps/kaipu-record/src/renderer/src/features/video-editor/session.ts`                           | Parse/preserve optional `preset` on `ZoomSegment` (additive in `version: 1`)                                                                                                  |
| `apps/kaipu-record/src/renderer/src/features/video-editor/export/export-reuse.ts`               | Add `ZOOM_COMPOSE_REVISION` to `editFingerprint` when zooms exist                                                                                                             |
| `apps/kaipu-record/src/renderer/src/features/video-editor/zoom/camera-path.test.ts`             | Update/add unit tests for optical coupling, zero clamp kink, rest boundaries, log-scale symmetry, off-display ignore                                                          |
| `apps/kaipu-record/src/renderer/src/features/video-editor/zoom/camera-path-incremental.test.ts` | Verify bit-for-bit parity between `buildCameraBuild` and `rebuildCameraPath`                                                                                                  |

## Edge Cases & Risks

- **Legacy saved sessions:** Existing sessions have `smoothing: 70` and no `preset`. Map legacy
  `smoothing` deterministically: `< 35 → "quick"`, `35..75 → "smooth"`, `> 75 → "cinematic"` when
  `preset` is absent.
- **Very short manual zooms (`1.0 s` minimum):** Proportional ramp scaling ensures `rampIn = 0.425 s`,
  `plateau = 0.15 s`, `rampOut = 0.425 s` — reaches full `scale` smoothly instead of aborting early.
- **Cuts slicing through a zoom segment:** Source-time simulation remains unchanged (ADR/Plan 06);
  export and preview read the same `CameraPath` at source timestamps.
- **Worker-bundle invariant:** `camera-path.ts` must continue importing only `@shared/cursor-track`
  and `./zoom-model`.

## Acceptance Criteria & Verification

1. **Zero clamp kink:** On a fixed zoom at `(0.40, 0.40)` scaling out `2.0× → 1.0×`, `|d²cx/dt²|`
   remains bounded and continuous across the entire ramp; `cx(t)` begins moving smoothly at `t = end - rampOutSec`, never freezing.
2. **Corner safety:** For any anchor in `[0, 1]²` and any `scale` in `[1, 4]`, `cropRect(cam)`
   never leaves `[0, 1]²` at any step, with zero state-velocity resets.
3. **Timeline honesty:** `cameraAt(path, seg.start)` and `cameraAt(path, seg.end)` both equal exact
   identity `{ cx: 0.5, cy: 0.5, scale: 1 }` when separated from neighboring segments.
4. **Log-scale midpoint:** At `u = 0.5` for a `4.0×` zoom, `scale === 2.0` (geometric mean), not
   `2.5` (arithmetic mean).
5. **Off-display stability:** Pointer moving to `x = 1.4` during a `follow` segment does not pull
   the camera toward `x = 1.0`.
6. **Incremental parity & perf:** `rebuildCameraPath` matches `buildCameraBuild` bit-for-bit;
   60-minute simulation completes in `< 30 ms`.
7. **Automated checks:** `bunx oxfmt --check .`, `bun run check-types`, and full `vitest` suite
   pass.

## Non-Goals

- Changing how auto-zoom segments are detected (Issue 02).
- Synthesizing VFR frames during zoom ramps (Issue 03).
- Motion blur rendering (Issue 05) or inspector UI redesign (Issue 07).
