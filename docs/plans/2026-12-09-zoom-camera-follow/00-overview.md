# Execution plan — zoom camera follow

Base commit `ec734142a` on `feat/zoom-v3-07-editor-zoom-ux-and-presets`, the top of the zoom v3
stack ([zoom v3 editor PR](https://github.com/niway-dev/kaipu-record/pull/763)), not `main`. The layer PRs of
this plan stack on top of that branch. Plan branch `plan/zoom-camera-follow`; it never merges.

Design: Opus 5.5 (lead) with Gemini 4 Neon (consultant), 2026-12-09. Outcomes: [outcomes.md](./outcomes.md).

## Problems

Zoom v3 chooses where and how deep to zoom well. Its motion reads as robotic (owner, after
watching a 12-minute export next to a Screenflare recording):

- Two of three auto-zooms are `mode: "fixed"`, so the camera sits still while the pointer moves:
  `detect-zoom-segments.ts:389` picks `"fixed"` when the click box diagonal is ≤
  `tightClusterDiag` (0.08). Measured: the camera moves in 21–22% of the frames where the pointer
  moves (outcomes O1).
- In `"follow"` mode the camera ignores the pointer during the zoom-in (`camera-path.ts:282-285`
  uses `entryFocus`), and then only moves once the pointer leaves a deadzone box of
  `0.58 × half` (`zoom-model.ts:70`, applied at `camera-path.ts:287-302`).
- Every ramp is the symmetric quintic `ease` (`camera-path.ts:80-83`) over short fixed times
  (`MOTION_PROFILES`, `zoom-model.ts:68-75`): 0.62 s in, 0.68 s out for `smooth`.
- Clicks become ~2 s zooms (`clickLeadMs` 600 + `clickHoldMs` 1400, `detect-zoom-segments.ts:36-37`)
  and only merge when ≤ 0.9 s apart _and_ ≤ 0.24 diagonal apart (`detect-zoom-segments.ts:231-250`),
  so the camera zooms out and back in 1–2.2 times a minute (O3).
- The scale stops short of the owner's 1.51×: the sharpness floor of 720 px caps a 1050 px source
  at 1.458× (`zoom-model.ts:57`, `detect-zoom-segments.ts:303-309`), and the click box can lower it
  further (`clickScale`, `detect-zoom-segments.ts:311-317`). Median: 1.458×.

What already works and must not regress: where zooms trigger, the pointer staying in view (N1),
preview = export from one `CameraPath`, the incremental rebuild, manual segments, saved sessions.

## Objective

Auto-zooms are 1.51× stretches that last seconds, follow the pointer continuously with a spring,
and zoom in over about a second and out a bit faster, with a fast start and a long settle.

## Shared invariants

- Preview, export and stills read the same `CameraPath`; `camera-path.ts` and `zoom-model.ts`
  import no DOM or React.
- `ZoomSegment` gains no field; saved sessions (`version: 1`) open unchanged.
- Segments with `origin: "manual"` are never rewritten; a manual `mode: "fixed"` still renders fixed.
- Ramps stay inside `[start, end]` (`motionRamps`, `zoom-model.ts:95-103`).
- `buildCameraPath` and the incremental `rebuildCameraPath` stay equal bit for bit
  (`camera-path-incremental.test.ts`).
- Any layer that changes how a given segment renders sets `ZOOM_COMPOSE_REVISION`
  (`export/export-reuse.ts:72`) to the value its issue doc gives: 01 `zoom7-warped-ramps`,
  02 `zoom8-continuous-follow`. 03 and 04 change detection only.

## Decisions for the owner

| Issue | Decision                                  | Default                                                                                      | Alternative                                                        |
| ----- | ----------------------------------------- | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| 02    | Follow deadzone                           | `0`: the camera always chases the (smoothed) pointer                                         | `0.2 × half`: small moves inside the centre do not move the camera |
| 03    | Default scale of a zoom added by hand     | `1.51`, like auto-zooms                                                                      | keep `2`                                                           |
| 03    | Sharpness floor `SHARP_WINDOW_MIN_HEIGHT` | `690` px: a 1050 px source (the owner's display) reaches 1.51× without the soft-zoom warning | keep `720`: 1050 px sources stay at 1.458× and O2 fails            |
| 04    | Distance limit when merging nearby clicks | none: the camera pans across while staying in                                                | keep a limit, `0.5` of the diagonal                                |

The default applies unless the owner vetoes it in a PR comment.

## Issue index

| ID  | Issue                                                                             | Priority | Depends on                              |
| --- | --------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| 01  | [Asymmetric, longer zoom ramps](./01-asymmetric-ramps.md)                         | P0       | None (stacks on the zoom v3 top branch) |
| 02  | [Spring follow through the whole zoom](./02-continuous-spring-follow.md)          | P0       | 01                                      |
| 03  | [Auto-zooms at 1.51× that follow the pointer](./03-auto-zoom-scale-and-follow.md) | P0       | 02                                      |
| 04  | [Nearby clicks become one zoomed-in stretch](./04-merge-nearby-zooms.md)          | P0       | 03                                      |

Index order is build order: the issues form one chain.

## Dry run

On 2026-12-09 every issue was applied in order on `ec734142a`, exactly as its doc says, in a scratch
checkout. After each one, the Verification command ran twice: once before the test edits, to list
the tests the production change breaks, and once after. Each doc's "Tests this change breaks" section
is that measured list. The verified result of each issue is in [`reference/`](./reference/).

At the top of the stack, every check passes: 3902 tests, `check-types`, and `oxlint` with the base's
29 warnings and no new ones. The metrics, measured with `tools/camera-path-metrics.ts`:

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

The first version of this plan listed the broken tests from a single run of all four issues
together, and assigned each failure to an issue by reasoning. That run cannot show which layer
breaks a test. Three tests that read the camera at a fixed time broke at issue 01, not at 02, and the
build stopped there. Every list in this plan now comes from a per-layer run.

## Deferred

- An in-repo vitest harness for the outcome metrics: the realistic fixtures are the owner's
  recordings and the repository is public. The metrics script lives in this plan's `tools/`.
- Motion blur tuning and the mini-map keyboard operation (open notes on the [zoom v3 editor PR](https://github.com/niway-dev/kaipu-record/pull/763)).
- Folding the result into `apps/documentation` feature docs: after the owner validates O8.
