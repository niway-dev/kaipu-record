---
title: "Zoom v3 — 06 unified cursor-camera stream & click pinning"
description: "Drive both the drawn cursor overlay and follow-mode camera from one smoothed trajectory, pin smoothed pointer positions through click coordinates so ripples never detach, and calibrate default cursor scale."
sidebar:
  order: 6
---

# Issue 06 — Unified Cursor-Camera Stream & Click Pinning

> **Status: 🟢 Ready to validate (prod review pending)** · **Priority: P1** · **Depends on:** [01](/plans/zoom-v3/01-coupled-camera-kinematics/), [02](/plans/zoom-v3/02-smart-auto-zoom-detection/) · **Blocks:** None

## Problem & Evidence

Even with a great camera path, the relationship between the cursor and the zoomed viewport breaks
the illusion of polish in four subtle ways found in `cursor-model.ts` and `camera-path.ts`:

1. **Two diverging coordinate streams:**
   - `cursor-model.ts:93-116` runs a zero-phase forward-backward exponential filter (`tau = 100 ms`
     at default `smoothing = 50`) to draw the vector pointer smoothly.
   - `camera-path.ts:196` ignores that smoothed path and tracks the **raw, jittery `CursorTrack`**
     shifted `+200 ms` forward. During `follow` zooms, subtle raw mouse tremors and smoothed cursor
     glides disagree, making the pointer feel slightly "floating" relative to the camera frame.
2. **Smoothed pointer detaches from click ripples:**
   When a user sweeps into a button, clicks, and immediately sweeps away, `cursor-model.ts:107-116`
   rounds the corner so the smoothed arrow tip passes _beside_ the button — while `cursor-model.ts:171`
   draws the click ripple at `project(click)` (raw click coordinates). Visually, the ripple pops
   out `15–40 px` away from the tip of the arrow!
3. **Oversized default cursor (`56 px` at 1080p):**
   `cursor-model.ts:29` sets `DEFAULT_CURSOR.size = 56`, which draws a `56 px`-tall arrow even at
   `1.0×` zoom — roughly `2.3×` the native macOS arrow size (~24 px). At `1.0×` full-screen view,
   the pointer looks cartoonishly huge; meanwhile it never adapts subtly when zoomed in.
4. **Hardcoded static arrow shape & zero physical tilt:**
   `cursor-model.ts:221-230` draws a rigid unrotated polygon with no directional tilt on fast travel
   and no spring-based click squash (the current click bounce is a linear `Math.sin` over 240 ms).

## Target Architecture

### 1. Shared Zero-Phase Smoothed Track with Click-Pinning (`smooth-cursor-track.ts`)

Extract cursor path smoothing out of `prepareCursor` into a pure shared helper
`smoothCursorTrack(track: CursorTrack, smoothing: number): CursorTrack` (worker-safe, zero DOM):

1. Run the existing zero-phase forward-backward exponential filter (`tau = smoothing * 1.6 ms`,
   skipping across off-display discontinuities and large jumps).
2. **Click-pinning constraint (key Apple / Screen Studio detail):**
   For every click `c` in `track.clicks` (when `clicksAvailable && isOnDisplay(c)`):
   - Compute the smoothing residual at the click timestamp:

     ```text
     dx = c.x - smoothX(c.t)
     dy = c.y - smoothY(c.t)
     ```

   - Blend a narrow Gaussian bell correction back into the smoothed track around `c.t` with
     `sigma = min(80 ms, tau)`:

     ```text
     pinnedX(t) = smoothX(t) + dx * exp(-((t - c.t)^2) / (2 * sigma^2))
     pinnedY(t) = smoothY(t) + dy * exp(-((t - c.t)^2) / (2 * sigma^2))
     ```

   - **Result:** At the exact instant of every click `t = c.t`, the smoothed cursor passes through
     `(c.x, c.y)` with **0 px error**, while remaining `C∞`-smooth entering and leaving the click —
     click ripples always burst directly from the exact arrow tip.

### 2. Feed Smoothed Track into `buildCameraPath`

- Both `CursorLayer` / `compose-output-frame.ts` and `buildCameraPath` consume the same
  `smoothCursorTrack` (using a gentle canonical camera-track smoothing when editable cursor is off,
  or the scene's `cursor.smoothing` when editable cursor is on).
- Because Issue 01 already ignores `!isOnDisplay(p)` samples, multi-monitor exits never pull the
  zoomed frame to the border.

### 3. Refined Default Cursor Proportions & Tactile Click Physics (`cursor-model.ts`)

- **Default size:** Recalibrate `DEFAULT_CURSOR.size` from `56` to **`38`** (on 1080p output —
  ~1.5× native macOS pointer, crisp and readable without looking oversized; existing saved sessions
  with custom sizes keep their saved numbers).
- **Subtle zoom-aware presence (optional polish):** Keep cursor crisp at vector resolution and
  scale softly with magnification as `baseSize * (1 + 0.12 * (scale - 1))` (capped at `1.25×` base),
  so the pointer feels subtly anchored to the lens without becoming huge at `3×`.
- **Spring click press + subtle velocity tilt:**
  - Replace the sine-wave `clickBounce` with a snappy ease-out press-and-release (`1.0 → 0.84` in
    `55 ms`, spring recovery to `1.0` over `185 ms`), matching Screen Studio's tactile click feel.
  - Add subtle horizontal velocity tilt (`clamp(vx * tiltGain, -12°, +12°)`) smoothly damped so
    the arrow leans gently in the direction of motion (disabled for `dot` and `spotlight` styles).
- Bump `CURSOR_COMPOSE_REVISION` (`"cursor4"` → `"cursor5"`) and `ZOOM_COMPOSE_REVISION` (now `"zoom6-smoothed-follow"`) in
  `export-reuse.ts`.

### As shipped

- Default arrow size `56` → `38`; size grows with magnification as `1 + 0.12 * (scale - 1)`, capped at `1.25×`.
- Press animation `1` → `0.84` in `55 ms`, then a spring back to `1`.
- Arrow velocity tilt, clamped to `12°`; not applied to `dot` or `spotlight`.
- A click inside a redaction no longer draws its ripple after the redaction ends.
- `tau = smoothing * 2 ms` (kept); the spec's `1.6` contradicted its own text.
- A tilt below `0.1°` is not visible, so it does not count as motion when the export picks its fill rate.
- `prepareCursor` precomputes the smoothed track once; sampling never depends on playback history, seek direction, frame rate or cut order.

## Files to Change

| File                                                                                     | Responsibility                                                                                                                      |
| ---------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `apps/kaipu-record/src/renderer/src/features/video-editor/cursor/smooth-cursor-track.ts` | New pure module: zero-phase filter + Gaussian click-pinning                                                                         |
| `apps/kaipu-record/src/renderer/src/features/video-editor/cursor/cursor-model.ts`        | Use `smoothCursorTrack`, refine default size (`38`), tactile press curve, subtle velocity tilt                                      |
| `apps/kaipu-record/src/renderer/src/features/video-editor/zoom/use-camera-path.ts`       | Smooth the recorded track before `buildCameraBuild`, so `follow` mode pans on the smoothed samples                                  |
| `apps/kaipu-record/src/renderer/src/pages/video-editor/video-editor-page.tsx`            | Pass `cameraSmoothing(cursorData)` to `useCameraPath`                                                                               |
| `apps/kaipu-record/src/renderer/src/features/video-editor/export/export-reuse.ts`        | Bump `CURSOR_COMPOSE_REVISION` to `"cursor5"`                                                                                       |
| `apps/kaipu-record/src/renderer/src/features/video-editor/cursor/cursor-model.test.ts`   | Verify click-pinning (`0 px` delta between arrow tip and click ripple at `t = click.t`), privacy redaction suppression, tilt bounds |

## Edge Cases & Risks

- **Rapid double-clicks (`< 150 ms` apart):** Applying independent Gaussian corrections to two
  adjacent clicks could over-correct if they overlap strongly. Solve by computing residuals
  sequentially or using normalized Shepard weights when two clicks fall within `3σ`.
- **Embedded-cursor recordings (`cursorPixels !== "excluded"`):** `CursorLayer` does not draw on
  top of embedded-cursor recordings; `buildCameraPath` still benefits from `smoothCursorTrack`
  (jitter-free follow panning) with zero double-cursor risk.
- **Privacy invariant:** When a redaction covers `sourceSeconds`, `prepareCursor` still returns
  `null` unconditionally (hiding both pointer and click ripple).

## Acceptance Criteria & Verification

1. **Zero ripple detachment:** On a synthetic track that sweeps `(0.2, 0.5) → (0.5, 0.5) [click] → (0.5, 0.8)`
   in 120 ms with `smoothing = 80`, the drawn cursor tip at `t = click.t` lands within `< 0.5 px`
   of the click ripple center.
2. **Smoothness preserved:** RMS acceleration of the smoothed track remains at least 70 % lower
   than the raw track on real mouse jitter fixtures.
3. **Preview === Export:** Both `CursorLayer` and `compose-output-frame.ts` invoke the exact same
   `prepareCursor` / `drawCursor` functions with identical output.
4. **Backward compatibility:** Existing sessions with explicitly saved `cursor.size` retain their
   value; default cursor revision bump invalidates stale exports cleanly.

## Non-Goals

- Capturing native OS cursor sprite changes (I-beam, pointer hand, resize) — tracked separately in
  `backlog/cursor-sprite-capture.md`.
