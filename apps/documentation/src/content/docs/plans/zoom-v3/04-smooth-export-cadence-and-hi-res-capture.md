---
title: "Zoom v3 — 04 smooth export cadence & hi-res capture"
description: "Eliminate 24 fps pulldown judder on exported zooms and resolve the 1080p→540p zoom-softness trap by aligning export frame cadence and HiDPI capture resolution."
sidebar:
  order: 4
---

# Issue 04 — Smooth Export Cadence & Sharpness-Aware Capture

> **Status: 🟢 Ready to validate (prod review pending)** · **Priority: P1** · **Depends on:** [03](/plans/zoom-v3/03-vfr-animation-frame-synthesis/) · **Blocks:** None

## Problem & Evidence

Even after fixing camera physics (Issue 01) and VFR freezes (Issue 03), two default pipeline
ceilings still prevent Kaipu's exports from looking like Screenflare or Apple demos:

1. **24 fps pulldown judder on the default export preset:**
   `apps/kaipu-record/src/renderer/src/features/video-editor/export/export-presets.ts:137-160` caps
   both `balanced` (default) and `light` at `maxFps: 24`.
   `frame-rate-cap.ts:7-8` documents the exact side effect:
   > "30 fps keeps four in five, 60 fps two in five."
   > Dropping 1 of every 5 frames from a 30 fps recording (or 3 of 5 from 60 fps) creates a visible
   > **uneven frame-hold cadence (judder)** during any smooth pan or zoom — 24 fps only looks smooth
   > in cinema because of a 180° shutter motion blur, never on crisp digital UI with uneven pulldown.
2. **Default capture `1080p` + `2.0×` zoom = blurry `540p` upscaling:**
   - `recording-quality.ts:141` sets `DEFAULT_QUALITY = QUALITY_PRESETS.balanced` = **`1080p @ 30fps`**.
   - `zoom-model.ts:50` defines `SHARP_WINDOW_MIN_HEIGHT = 720`.
   - On a Retina MacBook (`3024×1964`, `scaleFactor: 2`) or 4K desktop display, `fitToCap`
     downscales the screen to `1080p` _before_ recording, permanently throwing away 75 % of the
     native pixels that would make a `1.8×–2.0×` zoom razor-sharp!
   - By contrast, Screenflare and Screen Studio capture Retina displays at native/high resolution
     (1440p–4K) and export at 1080p–4K @ 60 fps so zooming `2×` is a lossless crop, not a blurry
     upscale.

## Target Design

### 1. Clean Frame Cadence in Export Presets (`export-presets.ts` & `export-worker.ts`)

Eliminate uneven `30 → 24` / `60 → 24` pulldown judder while respecting the GitHub 100 MB file-size
goal:

- **`balanced` (default):**
  - Raise `maxFps` from `24` to **`30`** (or **`60`** during short camera-motion ramps if VFR
    passthrough is enabled — see Adaptive Motion Cadence below!).
  - Why `30` (or `60` burst on ramps) beats `24`:
    - On a 30 fps source, `maxFps: 30` drops **0 frames** (zero pulldown judder!).
    - On a 60 fps source, `maxFps: 30` drops **exactly every other frame** (even 2:1 cadence, zero
      irregular stutter!).
    - In H.264 quantizer mode (`q30`, `keyFrameInterval: 10 s`), VFR static stretches cost **zero
      extra bytes**; moving from 24 → 30 fps on active motion increases average file size by only
      ~10–15 % (well within the GitHub 100 MB budget) while dramatically improving perceived quality.
- **Adaptive 60 fps zoom ramps (recommended architecture for `balanced` + `youtube-*` + `maximum`):**
  Because `export-worker.ts` already omits `frameRate` from `VideoTrackMetadata` (true VFR MP4,
  `export-worker.ts:256-262`), we can synthesize zoom-ramp frames (`isCameraMovingAt(t) === true`)
  at **`60 fps`** (via `animationFps = 60` in Issue 03) while keeping normal desktop activity at
  `30 fps` (or source fps)!
  - A typical 60 s recording with 6 zooms spends only `6 × 1.3 s ≈ 7.8 s` in zoom ramps: emitting
    60 fps exclusively during ramps adds `< 5 %` to total file size while giving **every single zoom
    transition native 60 fps Apple-like silkiness**!
- **`light` preset:** Keep `maxFps: 30` (even divisor of 30/60) with `quantizer: 33` — still
  smaller than `balanced`, zero 3:2 pulldown judder.
- Bump `ENCODE_REVISION` for `balanced` and `light` in `export-presets.ts:177-182` so old 24 fps
  cached exports are not reused.

### 2. HiDPI-Aware Default Capture Resolution (`recording-quality.ts`)

Resolve the 1080p→540p zoom softness trap on Retina / 4K displays without hurting low-end 1080p
laptops:

- Keep `RESOLUTION_STEPS = [720, 1080, 1440, 2160]`.
- Upgrade `QUALITY_PRESETS.balanced` from `{ resolution: 1080, fps: 30, bitrate: "medium" }` to:
  - **Option A (recommended):** `{ resolution: 1440, fps: 60, bitrate: "medium" }` (with `fitToCap`
    already guaranteeing _"never upscales (a source smaller than the cap stays native)"_ — see
    `recording-quality.ts:61`!).
    - On a 1080p display: `fitToCap(1920, 1080, 1440)` still records native `1920×1080` (zero
      overhead!).
    - On a Retina MacBook (`3024×1964`) or 1440p/4K monitor: records `2216×1440` (or `2560×1440`),
      giving **100 % razor-sharp `2.0×` zooms** (`1440 / 2.0 = 720p`, `isSoftZoom === false`) and
      **1:1 native pixel sharpness** on `1080p` exports up to `1.33×` (and crisp up to `2.0×`)!
  - **Option B (conservative bitrate/disk):** `{ resolution: 1440, fps: 30, bitrate: "medium" }` +
    rely on Adaptive 60 fps synthesis during zoom ramps in export (Issue 03 + §1 above). This keeps
    raw recording size flat (`medium = 8 Mbps`) while making both capture sharpness and exported zoom
    transitions top-tier!
- Recommend **Option B** as the default for `balanced` (zero disk-weight regression during capture,
  60 fps ramps on export, native 1440p sharpness on HiDPI displays), and keep `max` at
  `2160p @ 60fps` (or `1440p @ 60fps`).

### 3. Fill grid

The synthesized fills of a clip (screen and webcam) sit on one fixed grid, `gridOrigin + k / fps`,
where `gridOrigin` is the clip's source start minus its timeline start. A fill never restarts from
a decoded frame's own timestamp: decoded timestamps can jitter by a millisecond, and a restart at
each one leaves uneven gaps of about 32, 17 and 18 ms in a 60 fps ramp. A screen frame within half
a period of a slot takes that slot, and a tie at exactly half a period goes to the screen frame,
because a fill repeats content while the screen frame carries new content.

### 4. Frame-rate cap slots

The cap cuts the output timeline into slots of `1 / maxFps` and keeps the first frame of each.
`slotOf` rounds a tie at exactly half a period down, to the earlier slot: with a 60 fps source and
a 30 fps cap every second frame sits on a tie, and rounding down keeps the frame on the slot
boundary, so the output thins to every other frame without picking the late one of each pair.

### 5. Hardware-Encoder Measurement Gate (open: not run yet)

The gate is open: the benchmark has not run, so 🟢 above means the code is built and tested, not that these
numbers are measured. The pull request lists it under "Not verified".

Before flipping `QUALITY_PRESETS.balanced` and `QUALITY_TIERS.balanced`, run the existing benchmark
harness (`apps/documentation/src/content/docs/testing/export-memory-benchmark.md`) on macOS
(Apple Silicon + Intel) and Windows to verify:

1. File size per minute at `q30` with `30 fps` base + `60 fps` zoom ramps stays `≤ 8 MB/min`
   (updates `videoBytesPerMinute` estimate in `export-presets.ts` honestly).
2. Hardware VideoToolbox / MediaFoundation AVC encoder accepts 1440p VFR with 60 fps bursts at real
   time without falling back to OpenH264 software encoding.

## Files to Change

| File                                                                                     | Responsibility                                                                                                                                                       |
| ---------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/kaipu-record/src/shared/recording-quality.ts`                                      | Raise `QUALITY_PRESETS.balanced.resolution` to `1440` (native no-upscale on 1080p panels via `fitToCap`)                                                             |
| `apps/kaipu-record/src/renderer/src/features/video-editor/export/export-presets.ts`      | Change `balanced`/`light` `maxFps` from `24` to `30`, add optional `rampFps: 60` for animated transitions, bump `ENCODE_REVISION`, recalibrate `videoBytesPerMinute` |
| `apps/kaipu-record/src/renderer/src/features/video-editor/export/frame-rate-cap.ts`      | Allow `keep(outTs, { highCadence?: boolean })` or separate ramp cap so 60 fps zoom ramps are not thinned to 30 fps                                                   |
| `apps/kaipu-record/src/renderer/src/features/video-editor/export/export-worker.ts`       | Pass `animationFps = 60` during `motionLive` ramps and include ramp frames in `packetCountsFor`                                                                      |
| `apps/kaipu-record/src/shared/recording-quality.test.ts`                                 | Update preset expectations                                                                                                                                           |
| `apps/kaipu-record/src/renderer/src/features/video-editor/export/export-presets.test.ts` | Update `maxFps`, `ENCODE_REVISION`, and size estimate tests                                                                                                          |

## Edge Cases & Risks

- **Older user settings already saved in `settings-store.ts`:** Users who never changed quality
  from the old `balanced` preset may have `{ resolution: 1080, fps: 30, bitrate: "medium" }`
  persisted explicitly, which would silently show up as `"custom"` after `balanced` changes. Add a
  clean one-time migration (or store preset id vs custom overrides) so existing default users
  seamlessly inherit the sharper `1440p` cap on HiDPI screens. The migration runs only for a
  settings file below `RECORDING_QUALITY_VERSION`, so the same values picked afterwards stay a
  custom quality.
- **60 fps bursts on older players / Safari / Slack / GitHub:** All modern H.264 decoders (Chrome,
  Safari, QuickTime, GitHub, Slack, Discord) handle VFR MP4s with `1/60 s` minimum sample delta
  natively — validate playback in QuickTime, Chrome, Safari, and GitHub attachment preview before
  shipping.
- **Software encoder fallback (`OpenH264`):** When `encoding.softwareFallback` is true, disable the
  `60 fps` ramp boost (stay at `30 fps`) so software export time does not spike.

## Acceptance Criteria & Verification

1. **Zero pulldown judder:** A 30 fps recording exported with `balanced` drops `0` frames; a 60 fps
   recording drops every 2nd frame evenly (constant `33.3 ms` intervals), and zoom ramps emit even
   `16.7 ms` (60 fps) intervals.
2. **HiDPI sharpness:** Recording a 2× Retina display (`3024×1964`) with default `balanced` captures
   at `1440p` height, and default auto-zoom (`1.85×`) never shows the `zoomSoftHint` warning.
3. **1080p display safety:** Recording a `1920×1080` monitor with default `balanced` still captures
   at `1920×1080` (`fitToCap` never upscales).
4. **Export reuse safety:** Pre-change `balanced` exports (`q30-24fps-kfi10`) are never reused for
   the new encode revision.
5. **Visual benchmark:** Side-by-side comparison of the same recording exported before vs. after on
   QuickTime, Chrome, and GitHub confirms smooth zoom motion and crisp UI text.

## Non-Goals

- Changing YouTube 1440p / 4K or Maximum quality bitrates.
- Implementing optical motion blur (Issue 05).
