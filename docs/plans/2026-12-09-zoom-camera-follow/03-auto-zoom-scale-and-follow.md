# 03 — Auto zooms go to 1.51× and always follow

Priority `P0` · Depends on `02` · Branch `feat/zoom-follow-03-scale-and-follow`

## Problem

1. **About two thirds of auto zooms are locked.** A single click, or clicks closer than 8% of the
   display diagonal, produce a `mode: "fixed"` segment. In a fixed segment the camera never moves,
   which is the "camera stays still" the owner rejected. With issue 02 in place, follow segments
   follow the pointer, but locked segments still ignore it.
2. **The depth is not the agreed 1.51×.** The owner's recordings are 1050 px high. The sharpness
   floor of 720 px caps them at 1050 / 720 = 1.458×. The click cluster formula can lower that
   further. Measured median peak scale: 1.458 / 1.458 / 1.500 (outcome O2).

Verified on `ec734142a` (`apps/kaipu-record/src/renderer/src/features/video-editor/zoom/`):

- `detect-zoom-segments.ts:46-52`: `tightClusterDiag 0.08`, `clusterPadding 0.18`, `clickScale 2`, `dwellScale 1.6`, `minAutoScale 1.35`, `maxAutoScale 1.85`, `unknownSourceScale 1.6`.
- `detect-zoom-segments.ts:303-309` (`sharpAutoScale`): `sourceHeight / SHARP_WINDOW_MIN_HEIGHT`, clamped to `[minAutoScale, maxAutoScale]`.
- `detect-zoom-segments.ts:311-317` (`clickScale` function): the cluster span lowers the scale.
- `detect-zoom-segments.ts:385-391`: click segments set `scale: clickScale(c.box, sharpScale)` and `mode: diag <= tightClusterDiag ? "fixed" : "follow"`.
- `zoom-model.ts:57`: `SHARP_WINDOW_MIN_HEIGHT = 720`. `isSoftZoom` (`:60-62`) and the inspector's soft-zoom warning read it.
- `zoom-edits.ts:99`: a zoom the user adds by hand gets `scale: DETECTION.clickScale` (2).

## Scope

In scope:

- Auto click segments: the sharp scale, always `mode: "follow"`, anchor kept as the entry point.
- `maxAutoScale`, `dwellScale`, `unknownSourceScale` and `DETECTION.clickScale` set to `1.51`.
- `SHARP_WINDOW_MIN_HEIGHT` lowered to `690`.
- Removing the `clickScale` function, `tightClusterDiag` and `clusterPadding`.
- Updating the tests listed below.

Out of scope:

- Segments already saved in a session. Their `scale` and `mode` are stored and stay as they are (invariant N7).
- Manual `mode` switching in the inspector.
- Merge rules and click timings (issue 04).

## Design

| Action | Path                                                                                                                                                             | Change                                                                                                                                                                                                                        |
| ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Modify | `zoom/zoom-model.ts:57`                                                                                                                                          | `SHARP_WINDOW_MIN_HEIGHT = 690`                                                                                                                                                                                               |
| Modify | `zoom/detect-zoom-segments.ts:46-52`                                                                                                                             | Delete `tightClusterDiag` and `clusterPadding`. `clickScale: 1.51`, `dwellScale: 1.51`, `maxAutoScale: 1.51`, `unknownSourceScale: 1.51`. `minAutoScale` stays `1.35`.                                                        |
| Delete | `zoom/detect-zoom-segments.ts:311-317`                                                                                                                           | The `clickScale` function                                                                                                                                                                                                     |
| Modify | `zoom/detect-zoom-segments.ts:385-391` (from `const diag = …` to the `};` that closes the click return; the dwell `if (!c.box) { … }` block at `:377-384` stays) | Replace with `return { ...base, scale: sharpScale, mode: "follow" as const, anchor: { x: c.box.x, y: c.box.y } };`. Delete the `const diag = …` line. Keep the `diagDistance` helper: `:125`, `:155` and `:295` still use it. |

Resulting scale by source height (illustrative arithmetic, `min(1.51, max(1.35, h / 690))`):

| Source height          | Auto scale | `isSoftZoom`                                                                |
| ---------------------- | ---------- | --------------------------------------------------------------------------- |
| 720                    | 1.35       | true (720 / 1.35 = 533 < 690). Unchanged behavior: the floor is the minimum |
| 1050 (owner's display) | 1.51       | false (695 ≥ 690)                                                           |
| 1080                   | 1.51       | false (715)                                                                 |
| 1440, 2160             | 1.51       | false                                                                       |
| 0 (unknown)            | 1.51       | n/a                                                                         |

`zoom-edits.ts:99` needs no edit: it reads `DETECTION.clickScale`, which is now `1.51`.

| Edge case                               | Expected behavior                                                                                                                        |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| A single click                          | One follow segment, anchor on the click, scale = sharp scale                                                                             |
| Session saved with a fixed auto segment | Loads unchanged (stored `mode: "fixed"`). Re-running detection replaces it with a follow segment, as re-detection already replaces autos |
| Inspector soft-zoom warning             | Uses the new 690 floor through `isSoftZoom`, with no other change                                                                        |

## Tests this change breaks (measured)

Dry run on 2026-12-09: this issue's production change was applied on top of the previous issues, and the
Verification command was run before any test edit. Exactly these tests failed. The acceptance
criteria below fix every one of them, and no other test may fail:

- `detect-zoom-segments.test.ts > keeps a dwell zoom sharp on a 1080p recording (AC4)`
- `detect-zoom-segments.test.ts > aims a single click's segment at the click, locked, ending its ramp as the click lands (AC2)`
- `detect-zoom-segments.test.ts > locks a tight cluster on its centroid (AC3)`
- `detect-zoom-segments.test.ts > stays sharp on a 1080p recording (AC4)`
- `detect-zoom-segments.test.ts > caps the scale so every click of a merged group fits with padding (AC5)`
- `recording-zooms.test.ts > scales each recording's zooms to its own source height (AC6)`
- `initial-zooms.test.ts > scales the opened recording's zooms to the height it is given (AC6)`

`bun run check-types` also fails at `detect-zoom-segments.test.ts:423` (`clusterPadding` no longer exists) until AC5 replaces that test.

The verified result of this issue (production code and tests) is
[`reference/03.patch`](./reference/03.patch). It applies on the previous issue's result with
`git apply`. Build from the acceptance criteria. Use the patch to compare, or when a criterion and the
code disagree.

## Acceptance criteria

- [ ] **AC1** (mechanical) Constants as in the Design table. After AC5, `grep -rn "tightClusterDiag\|clusterPadding\|function clickScale" apps/kaipu-record/src` returns nothing.
- [ ] **AC2** (mechanical) `aims a single click's segment at the click, locked, ending its ramp as the click lands` (`detect-zoom-segments.test.ts:204`) is renamed `aims a single click's segment at the click and follows from there`, and expects `mode: "follow"`. The start and end checks stay. Issue 04 changes the timings, and the test reads them from `DETECTION`.
- [ ] **AC3** (mechanical) `locks a tight cluster on its centroid` (`:219`) is renamed `starts a tight cluster on its centroid and follows`, and expects `mode: "follow"` and `anchor.x` close to `0.505`.
- [ ] **AC4** (mechanical) `keeps a dwell zoom sharp on a 1080p recording` (`:168`) and `stays sharp on a 1080p recording` (`:378`): replace `toBeLessThanOrEqual(1.5)` with `toBe(1.51)`. Keep or add `expect(isSoftZoom(1080, scale)).toBe(false)`.
- [ ] **AC5** (mechanical) `caps the scale so every click of a merged group fits with padding` (`:408`) is replaced by `gives a merged group the sharp scale and a following camera`. Same four clicks and the same 2160 height. Expect one segment, `scale` `toBe(1.51)` and `mode` `"follow"`.
- [ ] **AC6** (mechanical) `scales each recording's zooms to its own source height` (`zoom/recording-zooms.test.ts:35`, height at `:36`) and `scales the opened recording's zooms to the height it is given` (`initial-zooms.test.ts:32`, in `video-editor/` itself, not `zoom/`; height at `:33`): change `const height = 1080` to `const height = 720`. Without a height, detection uses the fixture display (1000 × scale factor 2 = 2000 px), which gives 1.51. A height of 1080 also gives 1.51, so `not.toBe` would fail. At 720 the scale is `minAutoScale` 1.35, so the `not.toBe` assertion holds.
- [ ] **AC7** (mechanical) New test in `zoom/zoom-model.test.ts`: `isSoftZoom(1050, 1.51)` is `false`, and `isSoftZoom(1050, 1.53)` is `true`.

## Verification

```sh
cd apps/kaipu-record
bunx vitest run src/renderer/src/features/video-editor src/renderer/src/pages/video-editor
bun run check-types
bunx oxlint .
bunx oxfmt --check .
```

`ZOOM_COMPOSE_REVISION` stays as issue 02 set it. This issue changes which segments detection
proposes. It does not change how a given segment renders, so a cached export of the same segments
is still valid.

AC2–AC5 and AC7 fail before the change (`expected "fixed"`, `expected 1.458…`). After it, every
command exits `0`. Measure O1 and O2 with the plan's tool (command in `outcomes.md`): `followShare ≥ 0.85` on all three fixtures, and `medianPeakScale` is `1.51` on all three fixtures. All three record displays of at least 1050 px, and `h / 690` caps at 1.51 there.

## Stop and escalate if

- `detect-zoom-segments.ts:385-391` does not set `mode` from `tightClusterDiag`.
- Code outside `detect-zoom-segments.ts` and its test file uses `DETECTION.tightClusterDiag`, `DETECTION.clusterPadding` or the local `clickScale(box, sharpScale)` function. `DETECTION.clickScale` in `zoom-edits.ts:99` is expected and stays.
- A test not listed in "Tests this change breaks" fails, or a listed test still fails after its criterion.
- `followShare` (O1) is below `0.85` on any fixture.
