# Outcomes — zoom camera follow

Base commit `ec734142a` (top of the zoom v3 stack, branch `feat/zoom-v3-07-editor-zoom-ux-and-presets`).
Measured on the M5 (macOS, Apple Silicon), bun 1.4.5.

## How the measured outcomes are checked

Every `measured` row uses one command, run from `<checkout>/apps/kaipu-record`, once per fixture,
twice per commit (the output is deterministic; both runs must match):

```sh
bun --tsconfig-override=tsconfig.web.json \
  <plan checkout>/docs/plans/2026-12-09-zoom-camera-follow/tools/camera-path-metrics.ts \
  --repo <checkout> --track "$HOME/Movies/Kaipu Record/.kaipu/<fixture file>" --duration <seconds>
```

It runs Kaipu's own `detectZoomSegments` (sensitivity 50) and `buildCameraPath` on a recorded
cursor track (camera reads the track smoothed at 50, as the editor does) and prints JSON. No video
is involved. The fixtures are the owner's recordings and stay on the M5; the repository is public,
so they are not committed:

| Fixture | File in `~/Movies/Kaipu Record/.kaipu/`                                | `--duration` |
| ------- | ---------------------------------------------------------------------- | ------------ |
| A       | `Kaipu Recording 2026-12-09 at 11.28.17.cursor.json`                   | `814.312`    |
| B       | `Kaipu Recording 2026-11-19 at 15.31.26.cursor.json`                   | `970`        |
| C       | `transcribing demo Kaipu Recording 2026-11-14 at 23.07.59.cursor.json` | `722`        |

A target holds when it holds on all three fixtures. Baselines below are A / B / C.

| ID  | Kind     | Outcome                                             | How it is checked                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Baseline                                                     | Target    |
| --- | -------- | --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ | --------- |
| O1  | measured | The camera follows the pointer while zoomed in      | `followShare`: share of fully-zoomed frames with followable pointer motion in which the camera also moves                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | 0.207 / 0.220 / 0.224                                        | ≥ 0.85    |
| O2  | measured | Auto-zooms use 1.51×                                | `medianPeakScale`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | 1.458 / 1.458 / 1.500                                        | 1.50–1.51 |
| O3  | measured | Nearby zooms are one zoomed-in stretch, no pumping  | `pumpsPerMinute` (returns to 1× for less than 3 s between two stretches)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | 1.62 / 0.99 / 2.24                                           | ≤ 0.25    |
| O4  | measured | The camera stays in for seconds, not a pulse        | `medianHoldSeconds`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | 2.93 / 2.68 / 2.99                                           | ≥ 4.5     |
| O5  | measured | Zoom-in takes its time, like a camera approaching   | `medianRampInSeconds` (from 1.02× to 99% of ln peak)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | 0.43 / 0.43 / 0.43                                           | ≥ 0.70    |
| O6  | measured | Zoom-out is shorter than zoom-in                    | `medianRampOutSeconds` compared with `medianRampInSeconds`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | 0.48 vs 0.43 (longer) on all                                 | out < in  |
| O7  | measured | Zoom-out starts fast and settles long               | `medianRampOutPeakAt` (0.5 = symmetric)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | 0.57 / 0.56 / 0.55                                           | ≤ 0.45    |
| O8  | scenario | The owner sees a camera that follows and approaches | 1. At the top of the stack, `bun run dev`, open recording A, export it. 2. Run `apps/kaipu-record/scripts/zoom-motion/camera_motion.py measure` (on `main` once the [measurement tool PR](https://github.com/niway-dev/kaipu-record/pull/767) merges; until then on branch `chore/zoom-motion-measurement`; usage in `apps/documentation/src/content/docs/testing/zoom-motion-measurement.md`) on the export. 3. Owner watches it next to `~/Desktop/screenflare example Recording 2026-12-09 at 11.46.14.mp4`. Pass: holds report `pan moves/s ≥ 0.8` and the owner says it is not robotic | 2026-12-09 export of A: `pan moves/s` 0.06, owner: "robotic" | passes    |

## Metric definitions

The tool (`tools/camera-path-metrics.ts`) uses these thresholds. The outcome targets depend on them.

- **Zoomed in:** `scale > 1.02`. A _stretch_ is a run of zoomed-in frames.
- **Fully zoomed:** at least 90% of the stretch's `ln(peak scale)`. Only these frames count for `followShare` and `pointerVisibleShare`.
- **Ramp:** from `scale` 1.02 to 99% of `ln(peak)` (ramp-in), and back (ramp-out). `medianRampOutPeakAt` is where the ramp-out's fastest frame falls, as a share of the ramp.
- **Pointer moving:** faster than 0.05 frame widths per second, measured after clamping the pointer to `[0.5 / peak, 1 − 0.5 / peak]`. At the edge of the frame the camera must stop, so pointer motion past that clamp is not motion the camera could follow.
- **Camera moving:** its centre moves faster than 0.01 frame widths per second.
- **Pump:** a rest at 1× shorter than 3 s between two stretches.

## Dry run

Measured on 2026-12-09 on the top of the plan's dry run (base `ec734142a` plus `reference/01.patch`–`04.patch`), with `tools/camera-path-metrics.ts`.

| Outcome                  | A           | B           | C           | Target    |
| ------------------------ | ----------- | ----------- | ----------- | --------- |
| O1 `followShare`         | 0.949       | 0.963       | 0.959       | ≥ 0.85    |
| O2 `medianPeakScale`     | 1.51        | 1.51        | 1.51        | 1.50–1.51 |
| O3 `pumpsPerMinute`      | 0           | 0           | 0           | ≤ 0.25    |
| O4 `medianHoldSeconds`   | 6.46        | 5.58        | 5.0         | ≥ 4.5     |
| O5 `medianRampInSeconds` | 0.75        | 0.75        | 0.75        | ≥ 0.70    |
| O6 ramp-out vs ramp-in   | 0.52 < 0.75 | 0.52 < 0.75 | 0.52 < 0.75 | out < in  |
| O7 `medianRampOutPeakAt` | 0.42        | 0.42        | 0.42        | ≤ 0.45    |
| N1 `pointerVisibleShare` | 0.985       | 0.992       | 0.991       | ≥ 0.97    |
| N2 `zoomedShare`         | 0.464       | 0.373       | 0.525       | ≤ 0.60    |

With issue 01 alone, O5–O7 also hold: 0.73 s in, 0.50 s out, peak at 0.42–0.43.

## Must not break

| ID  | What stays true                                           | Check                                                                                                                             |
| --- | --------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| N1  | The pointer stays inside the visible window while zoomed  | `pointerVisibleShare` from the command above ≥ 0.97 on A, B, C (baseline 0.988 / 0.993 / 0.988)                                   |
| N2  | The video is not zoomed most of the time                  | `zoomedShare` ≤ 0.60 on A, B, C (baseline 0.349 / 0.280 / 0.391)                                                                  |
| N3  | Zoom, camera, export reuse, session and editor tests pass | `bunx vitest run src/renderer/src/features/video-editor src/renderer/src/pages/video-editor` in `apps/kaipu-record`, exit 0       |
| N4  | Types                                                     | `bun run check-types` in `apps/kaipu-record`, exit 0                                                                              |
| N5  | Lint and format                                           | `bunx oxlint .` exit 0 and `bunx oxfmt --check` on changed files exit 0, in `apps/kaipu-record`                                   |
| N6  | Stale exports are not reused                              | `ZOOM_COMPOSE_REVISION` in `src/renderer/src/features/video-editor/export/export-reuse.ts` differs from `"zoom6-smoothed-follow"` |
| N7  | Manual zooms and saved sessions are untouched             | `replaceAutoSegments` and `session` tests inside N3; a manual `mode: "fixed"` segment still renders fixed (`camera-path.test.ts`) |
