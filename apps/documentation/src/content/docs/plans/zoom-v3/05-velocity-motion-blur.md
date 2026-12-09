---
title: "Zoom v3 — 05 velocity-proportional optical motion blur"
description: "Add subtle, velocity-driven directional and radial motion blur during fast camera pans and zooms in export (and GPU-promoted preview) to eliminate digital strobing while keeping resting UI razor-sharp."
sidebar:
  order: 5
---

# Issue 05 — Velocity-Proportional Optical Motion Blur

> **Status: 🟢 Ready to validate (prod review pending) — implemented in this PR** · **Priority: P1** · **Depends on:** [01](/plans/zoom-v3/01-coupled-camera-kinematics/), [03](/plans/zoom-v3/03-vfr-animation-frame-synthesis/) · **Blocks:** None

## Problem & Evidence

Even with coupled S-curve kinematics (Issue 01) and 60 fps frame synthesis (Issues 03–04), pure
sharp digital scaling of UI interfaces (1 px borders, high-contrast dark-on-light text) exhibits
**subpixel shimmer and strobing** during rapid pans and zooms:

- `compose-output-frame.ts:405-413` crops a single instant `frame.crop` onto `ctx` with zero
  temporal integration.
- `use-camera-preview.ts:26` toggles `el.style.transform = ""` whenever `isIdentity(cam)` crosses
  `scale < 1.001`, de-promoting the DOM compositor layer and causing a visible **1-frame sharpening
  pop** at the start and end of every zoom.
- Screen Studio and Screenflare derive much of their "cinematic Apple lens" signature from
  **velocity-proportional motion blur** (180° shutter simulation): zero blur when the camera is
  stationary (100 % crisp text), subtle directional/radial blur proportional to travel velocity
  during camera motion.

## Target Architecture

### 1. Shutter-Angle Velocity Model (Pure Math, Zero Blur at Rest)

Using `cameraVelocityAt(path, t)` from Issue 01, compute the **screen-space pixel displacement**
across a virtual shutter window `dtShutter = shutterAngle / (360 * fps)` (default:
`shutterAngle = 180°`, i.e., half a frame exposure, scaled by an `intensity` factor defaulting to
`0.65` for crisp UI legibility):

```text
dxPx = vx * scale * W * dtShutter
dyPx = vy * scale * H * dtShutter
drPx = |vLogScale| * (hypot(W, H) / 2) * dtShutter
m    = max(hypot(dxPx, dyPx), drPx)
```

- **Activation deadband (zero overhead at rest):**
  If `m < 1.25 px`, **skip the motion-blur pass completely** (fast path: single `drawImage`, zero
  extra GPU/CPU cost, 100 % bit-exact sharp text).
  Clamp `m <= 24 px` so extreme manual jumps never wash out the frame.

### 2. Export Compositor Pass (`compose-output-frame.ts` — Multi-Subsample Accumulation)

Keep the worker 100 % OffscreenCanvas-compatible (no mandatory WebGL context loss fragility, with
an optional WebGL2 shader fast-path if profiling shows Canvas2D accumulation is too slow):

#### Primary implementation: Temporal Sub-Shutter Accumulation (Canvas2D)

When `m >= 1.25 px` on a clip frame:

- Choose adaptive sample count `N ∈ {3, 5, 7}` proportional to `m`:
  - `1.25 <= m < 4 px` → `N = 3`
  - `4 <= m < 10 px` → `N = 5`
  - `m >= 10 px` → `N = 7`
- Sample the **exact `CameraPath`** at `N` symmetric offsets inside the shutter window:
  `t_k = t + (k / (N - 1) - 0.5) * dtShutter` for `k = 0 .. N - 1`.
- Draw `work` (already holding source frame + redactions + content-pinned overlays) `N` times onto
  `ctx` with `cropRectPx(cameraAt(camera, t_k), width, height)` using progressive exact-average
  alpha weights `alpha_k = 1 / (k + 1)` (first draw opaque `globalAlpha = 1`, second `0.5`, third
  `0.333`, … — **mathematically equivalent to an exact uniform box filter with zero extra
  accumulation buffer**).
- **Why sub-shutter camera accumulation is superior to CSS/SVG `blur()`:**
  1. Produces **true combined directional + radial zoom blur** (edges stretch radially outward on
     zoom-in and along the exact curved pan trajectory during diagonal pans).
  2. Automatically respects **redactions** (drawn onto `work` _before_ the crop, so redacted pixels
     can never bleed unredacted content into the blur).
  3. Zero new dependencies, works identically on macOS, Windows, Linux, MP4 export, and GIF export
     (same `createOutputComposer`).
  4. Runs **only on ramp frames** (`~5–15 %` of a recording); static and resting frames hit the
     exact single-`drawImage` path with 0 ms overhead.

#### Optional WebGL2 Shader Upgrade (Performance Escape Hatch)

If benchmarking on 4K exports shows 7-tap Canvas2D `drawImage` exceeds 12 ms/frame on non-GPU
software renderers, swap the inner loop for a single-pass WebGL2 `OffscreenCanvas` fragment shader
evaluating the exact same `N`-tap affine crop UV loop on GPU (`< 0.5 ms` at 4K), keeping the
Canvas2D path as an automatic fallback when WebGL2 is unavailable.

### 3. Preview Compositor Polish (`use-camera-preview.ts` & `preview-stage.module.css`)

1. **Eliminate GPU layer-promotion pop:**
   - Add `will-change: transform;` to `.content` in `preview-stage.module.css` when the scene has
     any zoom segments (or keep `transform: scale(1) translate3d(0, 0, 0)` while playback is active)
     instead of clearing `el.style.transform = ""` on every `isIdentity` transition.
   - Switch `cameraTransform` in `camera-css.ts` to `translate3d` + `scale` (or `matrix`) to stay
     permanently on the GPU compositor thread.
2. **Optional lightweight preview motion blur:**
   - Keep preview blur subtle and zero-cost (optional velocity-driven SVG `<feGaussianBlur>`
     directional filter or disabled during scrubbing, enabled only during playback when
     `m >= 2 px`), since preview prioritizes 60/120 fps responsiveness and export delivers exact
     multi-tap optical blur.

### 4. Scene Setting & Fingerprint

- Add optional `motionBlur?: boolean` (default `true` for new zoom-v3 scenes, `false` when parsing
  pre-v3 sessions so existing projects do not unexpectedly change on re-open) or a `motionBlur`
  toggle in the Zoom/Detection panel.
- Bump `ZOOM_COMPOSE_REVISION` in `export-reuse.ts` whenever motion blur is enabled so cached
  exports without blur are never reused.

Not built in this PR:

- The optional preview motion blur.
- The optional WebGL2 shader path.
- A Zoom-panel toggle for `motionBlur`.

## Files to Change

| File                                                                                           | Responsibility                                                                                                                                         |
| ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `apps/kaipu-record/src/renderer/src/features/video-editor/zoom/camera-path.ts`                 | Add `motionBlurSamples(path, t, width, height, fps)` returning empty/1-element fast path below deadband or `N` exact sub-shutter `CameraState` samples |
| `apps/kaipu-record/src/renderer/src/features/video-editor/export/compose-output-frame.ts`      | Replace single `drawImage` zoom crop with progressive-alpha multi-sample loop when `motionBlurSamples.length > 1`                                      |
| `apps/kaipu-record/src/renderer/src/features/video-editor/zoom/camera-css.ts`                  | Use GPU-promoted `scale(...) translate3d(..., 0)` transform                                                                                            |
| `apps/kaipu-record/src/renderer/src/features/video-editor/zoom/use-camera-preview.ts`          | Avoid clearing `transform` to `""` mid-playback (prevent compositor de-promotion pop)                                                                  |
| `apps/kaipu-record/src/renderer/src/features/video-editor/components/preview-stage.module.css` | Add compositor hint for `.content`                                                                                                                     |
| `apps/kaipu-record/src/renderer/src/features/video-editor/export/export-reuse.ts`              | Include motion-blur revision in `editFingerprint`                                                                                                      |
| `apps/kaipu-record/src/renderer/src/features/video-editor/export/compose-output-frame.test.ts` | Verify single draw at rest, progressive-alpha multi-draw during fast zoom ramp, redaction isolation                                                    |

## Edge Cases & Risks

- **Export speed on long 4K takes:** Measure ms/frame at 1080p, 1440p, and 4K with `N = 5` and
  `N = 7`. Cap `N = 5` at 4K if Canvas2D exceeds budget, or promote the WebGL2 shader path.
- **GIF exports:** GIF has a 256-color palette and low frame rate (10–15 fps); motion blur introduces
  extra intermediate gray levels that inflate GIF palette noise and file size. **Disable motion blur
  in `gif-worker.ts`** (pass `motionBlur: null` to `createOutputComposer`).
- **Still frame capture (`still` mode in `gif-worker.ts`):** Always disable motion blur for still
  PNG captures so exported screenshots are 100 % crisp even mid-transition.
- **Cursor layer sharpness:** The vector cursor (`drawCursor`) is drawn _after_ the crop; optionally
  apply a matching subtle cursor trail only on high-speed pointer motion, or keep the cursor crisp
  (Screen Studio lets users toggle cursor motion blur independently; keeping cursor crisp in v3.0
  is clean and predictable).

## Acceptance Criteria & Verification

1. **Zero blur at rest:** During any unzoomed frame or `fixed` zoom plateau, `motionBlurSamples`
   returns `1` sample and `compose-output-frame.ts` executes the exact single-`drawImage` path.
2. **Exact progressive alpha:** For `N` samples, the alpha sequence is `1, 1/2, 1/3, ..., 1/N`,
   producing an exact `1/N` equal-weight composite with no brightness drift and no alpha leak.
3. **Redaction safety:** Blurring across a frame with an active redaction samples only from `work`
   (already redacted), never from the raw decoded frame.
4. **No GIF/still regression:** `gif-worker.ts` passes `motionBlur: null`.
5. **No preview pop:** Scrubbing or playing across `scale = 1.001` shows zero 1-frame subpixel
   sharpness flicker on text.

## Non-Goals

- Real-time WebGL video preview pipeline rewrite (DOM GPU transform stays fast and simple).
- Separate per-object motion blur on floating images or webcam bubble.
