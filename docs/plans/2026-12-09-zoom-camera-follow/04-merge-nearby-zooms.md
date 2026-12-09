# 04 — Fewer, longer zooms: merge what follows closely in time

Priority `P0` · Depends on `03` · Branch `feat/zoom-follow-04-merge-nearby`

## Problem

The camera zooms in for about 3 s, zooms out, and zooms in again a moment later. The owner sees
it as pumping. Screenflare holds for about 8.5 s and pans while zoomed. Measured on the base:

| Fixture | Pumps per minute (O3) | Median hold (O4) |
| ------- | --------------------- | ---------------- |
| A       | 1.62                  | 2.93 s           |
| B       | 0.99                  | 2.68 s           |
| C       | 2.24                  | 2.99 s           |

A pump is a return to 1× that lasts less than 3 s.

Two rules split activity that belongs together:

1. Two candidate zooms merge only when they are less than 0.9 s apart **and** less than 24% of the
   display diagonal apart. Once the camera follows the pointer (issues 02 and 03), distance on
   screen is no reason to split. The camera can pan there.
2. A click gets 0.6 s before it and 1.4 s after it. That is too short for the next click to arrive
   while the zoom is still open.

Verified on `ec734142a` (`apps/kaipu-record/src/renderer/src/features/video-editor/zoom/`):

- `detect-zoom-segments.ts:36-37`: `clickLeadMs: 600`, `clickHoldMs: 1400`.
- `detect-zoom-segments.ts:40-41`: `mergeGapMs: 900`, `mergeDistance: 0.24`.
- `detect-zoom-segments.ts:231-252` (`merge`): the condition at `:236-241` checks the gap and the distance.
- `detect-zoom-segments.calibration.test.ts:8`: `MAX_COVERAGE = 0.45`.

## Scope

In scope:

- Remove the distance condition and the `mergeDistance` constant.
- `mergeGapMs` 2600, `clickLeadMs` 900, `clickHoldMs` 2000.
- Calibration coverage budget 0.60 for the click-heavy demo; the dwell test keeps 0.45.
- Updating the tests listed below.

Out of scope:

- Dwell timings (`dwellLeadMs`, `dwellHoldMs`, `dwellMaxZoomMs`), `clusterGapMs`, `clusterRadius`.
- `resolveOverlaps`. It stays, because a click candidate and a dwell candidate can still overlap before merge.
- Any camera simulation change, including `CAMERA.chainGapSeconds`. After this issue, auto zooms are always more than 2.6 s apart, so the chain gap only affects manual zooms.

## Design

| Action | Path                                              | Change                                                                                                                                                                             |
| ------ | ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Modify | `zoom/detect-zoom-segments.ts:36-37`              | `clickLeadMs: 900`, `clickHoldMs: 2000`                                                                                                                                            |
| Modify | `zoom/detect-zoom-segments.ts:40-41`              | `mergeGapMs: 2600`. Delete `mergeDistance`.                                                                                                                                        |
| Modify | `zoom/detect-zoom-segments.ts:236-241`            | The condition becomes `last && c.start - last.end <= DETECTION.mergeGapMs`. The `track` parameter of `merge` becomes unused: remove it and its argument at the call site (`:364`). |
| Modify | `zoom/detect-zoom-segments.calibration.test.ts:8` | `MAX_COVERAGE = 0.6`; add `MAX_DWELL_COVERAGE = 0.45` for the dwell test                                                                                                           |

Why 0.60: merging raises the share of time spent zoomed in. The dry run of the whole plan measured
`zoomedShare` 0.464 / 0.373 / 0.525 on the three fixtures. The owner asked for longer zooms that
follow, so the budget moves with it. N2 in `outcomes.md` caps it at 0.60.

| Edge case                                            | Expected behavior                                                                              |
| ---------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Two clicks at opposite corners, 1.5 s apart          | One follow segment. The anchor is the click-count-weighted centroid (`mergeBoxes`, `:217-229`) |
| Two clicks more than 2.6 s apart after lead and hold | Two segments, a rest between them                                                              |
| A click inside a long dwell                          | One click segment that lasts as long as the dwell (≤ `dwellMaxZoomMs` + hold)                  |

## Tests this change breaks (measured)

Dry run on 2026-12-09: this issue's production change was applied on top of the previous issues, and the
Verification command was run before any test edit. Exactly these tests failed. The acceptance
criteria below fix every one of them, and no other test may fail:

- `detect-zoom-segments.test.ts > keeps far-apart clicks as separate segments with a gap between them (AC2)`
- `detect-zoom-segments.test.ts > hands over at the next start when far-apart segments would overlap (AC3)`
- `detect-zoom-segments.test.ts > lets the later click win when the earlier one cannot keep the minimum length (AC4)`
- `detect-zoom-segments.test.ts > never overlaps segments and never drops one below the minimum length (AC5)`
- `detect-zoom-segments.test.ts > proposes the pauses from the dwell sensitivity floor (AC6)`
- `detect-zoom-segments.test.ts > keeps the click and the part of a long dwell that outlasts it (AC7)`

The verified result of this issue (production code and tests) is
[`reference/04.patch`](./reference/04.patch). It applies on the previous issue's result with
`git apply`. Build from the acceptance criteria. Use the patch to compare, or when a criterion and the
code disagree.

## Acceptance criteria

- [ ] **AC1** (mechanical) Constants as in the Design table. `ZOOM_COMPOSE_REVISION` stays as issue 02 set it: this issue changes detection only. `grep -rn "mergeDistance" apps/kaipu-record/src` returns nothing.
- [ ] **AC2** (mechanical) `keeps far-apart clicks as separate segments with a gap between them` (`detect-zoom-segments.test.ts:340`) is renamed `keeps clicks further apart in time than the merge gap as separate segments`. Its second click moves from `click(8000, 0.9, 0.9)` to `click(12_000, 0.9, 0.9)`, and the anchor expectation follows it. Lead and hold now end the first segment at 7.0 s and start the second at 11.1 s, a 4.1 s gap.
- [ ] **AC3** (mechanical) `hands over at the next start when far-apart segments would overlap` (`:349`) is replaced by `fuses clicks far apart on screen when they follow each other`: `detect([click(5000, 0.1, 0.1), click(6500, 0.9, 0.9)])` → exactly one segment, `mode` `"follow"`, `anchor.x` and `anchor.y` close to `0.5`.
- [ ] **AC4** (mechanical) Delete `lets the later click win when the earlier one cannot keep the minimum length` (`:354`). Its two clicks now always merge, and AC3 covers that.
- [ ] **AC5** (mechanical) `never overlaps segments and never drops one below the minimum length` (`:358`): use four clicks `[0.1, 0.9, 0.1, 0.9]` at `5000 + i * 5600` ms, so they stay separate (gap 2.7 s > 2.6 s) within the 30 s fixture. Keep its assertions.
- [ ] **AC6** (mechanical) `proposes the pauses from the dwell sensitivity floor` (`:441`): in the `paused` fixture (`:429-437`), move the second pause from `idle(10_000, 14_000, 0.7, 0.7)` to `idle(13_000, 17_000, 0.7, 0.7)`. The two pauses are then more than the merge gap apart, and `toHaveLength(2)` holds. `proposes nothing at the default sensitivity` (`:438`) passes unchanged.
- [ ] **AC7** (mechanical) `keeps the click and the part of a long dwell that outlasts it` (`:466`) is renamed `extends the click zoom through the long dwell that follows it`. Same fixture. Expect exactly one segment with `trigger` `"click"`, `start ≤ 5 - DETECTION.clickLeadMs / 1000`, `end > 14`, anchor `{ x: 0.1, y: 0.1 }`, and no segment with `trigger` `"dwell"`.
- [ ] **AC8** (mechanical) `zooms stay within the coverage budget` (`detect-zoom-segments.calibration.test.ts`, click-heavy demo) passes with `MAX_COVERAGE = 0.6`. Add `const MAX_DWELL_COVERAGE = 0.45;` and use it in `keeps dwell zooms within the coverage budget at maximum sensitivity` (`:25`), so the dwell guard keeps its old strength; that test passes at 0.45.

## Verification

```sh
cd apps/kaipu-record
bunx vitest run src/renderer/src/features/video-editor src/renderer/src/pages/video-editor
bun run check-types
bunx oxlint .
bunx oxfmt --check .
```

AC3 and AC7 fail before the change: two segments where one is expected. After it, every command
exits `0`.

Then measure every outcome in `outcomes.md` (O1–O7, N1, N2) on the three fixtures with the plan's
tool. Paste the JSON summary into this PR's Evidence section.

## Stop and escalate if

- `merge` (`detect-zoom-segments.ts:231-252`) has any condition other than the gap and the distance.
- AC7's merged segment ends at or before 14 s, or a dwell segment remains.
- A test not listed in "Tests this change breaks" fails, or a listed test still fails after its criterion.
- AC6 still yields one segment after moving the pause. That means a dwell rule this plan did not read is merging them.
- `zoomedShare` is above `0.60` (N2) or `pointerVisibleShare` is below `0.97` (N1) on any fixture.
