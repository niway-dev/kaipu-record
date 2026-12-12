---
title: "Zoom v3 — 07 editor zoom UX, live preview & motion presets"
description: "Let users see the real zoomed picture while adjusting zoom controls, replace the cryptic 0-100 smoothness slider with calibrated Apple-style motion presets, visualize ramps on the timeline, and add one-click auto-zoom clearing."
sidebar:
  order: 7
---

# Issue 07 — Editor Zoom UX, Live Preview & Motion Presets

> **Status: 🟢 Ready to validate (prod review pending)** · **Priority: P2** · **Depends on:** [01](/plans/zoom-v3/01-coupled-camera-kinematics/), [02](/plans/zoom-v3/02-smart-auto-zoom-detection/) · **Blocks:** None

## Problem & Evidence

Even after the engine produces near-perfect zooms, the editor UX creates unnecessary friction
whenever a user inspects or adjusts a segment:

1. **Blind editing on selection:**
   In `apps/kaipu-record/src/renderer/src/pages/video-editor/video-editor-page.tsx:2230-2245`,
   selecting a zoom segment sets `cameraApplied = false` and switches the entire stage to the
   unzoomed full frame + dashed `CameraBox` overlay (`camera-box.tsx`).
   - While dragging the **Zoom Level** slider or choosing a **Motion** feel, the user **cannot see
     the actual zoomed picture**, cannot judge text sharpness, and cannot watch the transition play
     until they deselect the block!
2. **Cryptic `Smoothness (0–100)` slider:**
   `zoom-inspector.tsx:79-90` exposes a raw `0–100` integer slider. Users have no intuition for the
   difference between `62` and `74`, and extreme values produce sluggish or robotic springs.
   Screen Studio and Screenflare expose **3–4 named, musically tuned motion presets**
   (`Quick` · `Smooth` · `Cinematic`) that always look good.
3. **No visual ramp affordance on timeline blocks:**
   With Issue 01 making zoom-in and zoom-out ramps live strictly _inside_ `[start, end]`, the
   timeline zoom block in `zoom-lane.tsx` should subtly render the ramp-in and ramp-out shoulders
   (e.g., tapered opacity/gradient or subtle wedge marks) so the user immediately sees _where_ the
   zoom finishes arriving and _where_ it begins returning.
4. **No 1-click "Remove all zooms" / "No auto-zooms" action:**
   When a user wants a completely clean, unzoomed take (e.g., for a full-screen architecture
   walkthrough), they currently have to select and delete every segment one by one (or drag
   Sensitivity to 0 and delete any manual ones).

## Target UX Design

### 1. Live-Zoom Preview by Default + On-Demand Framing Box

Flip the preview mode when a zoom segment is selected:

- **Default when a zoom is selected:** Keep `cameraApplied = true` so the stage shows the **real
  zoomed output** live as the user drags **Zoom Level**, switches **Motion Preset**, or presses
  **Space** to audition the transition!
- **Repositioning the focus point (two intuitive paths):**
  1. **Direct click-to-focus / drag on stage (or "Adjust framing" toggle button in the inspector):**
     Clicking an **"Adjust framing" (`Encuadrar`)** button in `ZoomInspector` — or holding a
     modifier / dragging inside the stage — momentarily reveals the full-frame `CameraBox` overlay
     so the user can drag the exact framing rectangle to any corner of the screen, then smoothly
     returns to the live zoomed view on release (or toggle off).
  2. **Mini-map framing indicator (optional compact widget inside `ZoomInspector`):**
     A tiny 16:9 interactive wireframe thumbnail (`~100% × 96px`) inside the inspector showing the
     screen bounds and the live zoom rectangle — dragging the rectangle in the mini-map updates
     `anchor` while the **main stage previews the zoomed picture in real time**!
     _(This is the exact pattern Screen Studio uses: you drag the target point in the inspector
     preview and watch the full-size stage frame it live!)_

### 2. Motion Presets in `ZoomInspector`

Replace the raw `0–100` `Smoothness` slider with a 3-option segmented control backed by
`ZoomSegment.preset` (from Issue 01):

| Preset key  | EN label    | ES label     | Feel                                            |
| ----------- | ----------- | ------------ | ----------------------------------------------- |
| `quick`     | `Quick`     | `Rápido`     | Crisp ~0.42 s transitions for fast workflows    |
| `smooth`    | `Smooth`    | `Suave`      | **Default** — balanced ~0.62 s Apple-like glide |
| `cinematic` | `Cinematic` | `Cinemático` | Unhurried ~0.88 s showcase glide                |

- Keep the Inspector compact:
  1. Header (`Zoom N` + trigger badge: `Click` / `Manual` / `Pause`)
  2. Range (`0:04.4 → 0:07.1`)
  3. **Level** slider (`1.2×` – `3.0×`, soft cap hint if `isSoftZoom`, plus quick chips `1.5×` · `1.8×` · `2.2×`)
  4. **Motion** segmented control (`Quick` · `Smooth` · `Cinematic`)
  5. **Focus** mode (`Pinned` / `Follow cursor`) + interactive mini-map / "Frame on canvas" toggle
  6. **Remove zoom** button

### 3. Ramp Shoulders on `ZoomLane`

In `zoom-lane.tsx`:

- Read `rampInSec` and `rampOutSec` from the segment's resolved motion preset (same helper `camera-path.ts`
  uses, clamped for short segments).
- Render subtle lighter/angled shoulders on the left (`rampInSec / duration`) and right
  (`rampOutSec / duration`) of each zoom pill on the timeline. Now the timeline pill is a **1:1
  visual contract** with the rendered camera envelope.

### 4. One-Click Clear / Reset in `DetectionPanel`

In `detection-panel.tsx`:

- Add a clean secondary action **"Clear zooms" (`Quitar zooms`)** (enabled whenever
  the scene has any zoom, including zooms inside cut-away footage: `totalZooms > 0`) that commits a single undoable scene action removing all zooms (so
  `⌘Z` restores everything instantly if clicked by mistake!).
- Keep **Sensitivity** (`0–100`, where `0` = off, `50` = default clicks) and **Re-analyse**.

### 5. UI Map, Catalog & i18n Compliance

Per `CLAUDE.md` and the [UI state catalog](/features/ui-state-catalog/):

- Add all new copy keys in **both** `packages/i18n/messages/es.json` (neutral Spanish) and
  `packages/i18n/messages/en.json`.
- Update `apps/kaipu-record/src/shared/ui-map.ts` and `ui-catalog/catalog/editor-video.ts` states
  for the updated `ZoomInspector` (live-preview selected state + framing-box state) and
  `DetectionPanel`.

## Files to Change

| File                                                                                                | Responsibility                                                                                                                           |
| --------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/kaipu-record/src/renderer/src/features/video-editor/components/inspector/zoom-inspector.tsx`  | Replace `Smoothness` slider with `Quick / Smooth / Cinematic` presets, add quick scale chips, add framing mini-map / framing-mode toggle |
| `apps/kaipu-record/src/renderer/src/features/video-editor/components/inspector/detection-panel.tsx` | Add single-undo "Clear zooms" action                                                                                                     |
| `apps/kaipu-record/src/renderer/src/features/video-editor/zoom/zoom-edits.ts`                       | Add `clearAllZooms(scene)` and support `preset` in `ZoomPatch`                                                                           |
| `apps/kaipu-record/src/renderer/src/features/video-editor/components/zoom-lane.tsx`                 | Render ramp-in / ramp-out visual shoulders inside each zoom block                                                                        |
| `apps/kaipu-record/src/renderer/src/pages/video-editor/video-editor-page.tsx`                       | Keep `cameraApplied = true` when a zoom is selected unless framing-box mode is active                                                    |
| `packages/i18n/messages/es.json` & `packages/i18n/messages/en.json`                                 | Add neutral Spanish & English keys for presets, framing toggle, and clear-all                                                            |
| `apps/kaipu-record/src/shared/ui-map.ts` & `apps/kaipu-record/ui-catalog/catalog/editor-video.ts`   | Register new UI areas/states for visual catalog coverage                                                                                 |
| `apps/kaipu-record/src/renderer/src/features/video-editor/components/inspector/inspector.test.tsx`  | Unit tests for preset switching, framing toggle, clear-all undoability                                                                   |

## Edge Cases & Risks

- **Annotations while a zoom is selected:** Because `cameraApplied = true` keeps the zoomed
  transform active, ensure clicking an annotation tool (`Arrow`, `Box`, `Text`, `Blur`) still
  deselects the zoom and restores `1.0×` canvas coordinates (preserving the existing invariant in
  `video-editor-page.tsx:2153`).
- **Playhead outside selected zoom:** `selectZoom` already seeks the playhead into the middle of
  the selected zoom segment (`select-seek.ts`), so keeping `cameraApplied = true` immediately shows
  the zoomed framing on click.
- **Undo/redo granularity:** "Clear zooms" must push exactly one history entry (`controller.commit`),
  so `⌘Z` brings back all auto and manual zooms cleanly.

## Acceptance Criteria & Verification

1. **Live preview:** Selecting a zoom segment keeps the preview zoomed; dragging the **Level**
   slider updates the live zoomed picture smoothly at 60 fps without switching to an unzoomed box.
2. **Framing control:** Dragging the inspector mini-map (or toggling "Adjust framing" on the canvas)
   reframes the zoom anchor live and flips the segment to `mode: "fixed"` + `origin: "manual"`.
3. **Motion presets:** Switching between `Quick`, `Smooth`, and `Cinematic` updates `segment.preset`,
   rebuilds `CameraPath`, and updates the ramp shoulders on `ZoomLane`.
4. **One-click clear + undo:** Clicking "Clear zooms" removes every zoom segment in one step;
   pressing `⌘Z` restores them identically.
5. **Catalog & i18n checks:** `ui-catalog` coverage tests, `oxlint`, `oxfmt --check`, typechecks,
   and `vitest` all pass.

## Non-Goals

- Keyframe curve editors or custom cubic-bezier handle UI (presets cover 99 % of use cases cleanly).
- Auto-applying a background gradient/padding by default (separate product decision).
