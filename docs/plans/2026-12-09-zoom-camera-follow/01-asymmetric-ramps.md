# 01 — Asymmetric, longer zoom ramps

Priority `P0` · Depends on `None` (stacks on `feat/zoom-v3-07-editor-zoom-ux-and-presets`, the [zoom v3 editor PR](https://github.com/niway-dev/kaipu-record/pull/763)) · Branch `feat/zoom-follow-01-asymmetric-ramps`

Build from branch `feat/zoom-v3-07-editor-zoom-ux-and-presets` at `ec734142a` or later. Do not branch from `main`; it lacks zoom v3.

## Problem

Every zoom-in and zoom-out uses the same symmetric quintic over short fixed times. The fastest
moment is exactly halfway, and the zoom-out takes longer than the zoom-in. It reads as a servo, not a
camera approaching. Measured on the base: zoom-in 0.43 s, zoom-out 0.48 s, zoom-out peak at 0.55–0.57
of the ramp (outcomes O5–O7).

Verified on `ec734142a`:

- `apps/kaipu-record/src/renderer/src/features/video-editor/zoom/camera-path.ts:80-83` (`ease`): the quintic `6x⁵ − 15x⁴ + 10x³`, peak speed at `x = 0.5`.
- `camera-path.ts:273` uses `ease` for the hand-off between chained zooms, `:284` for the ramp-in, `:305` for the ramp-out (`u = 1 - ease(...)`).
- `zoom-model.ts:68-75` (`MOTION_PROFILES`): `smooth` is `rampInSec 0.62, rampOutSec 0.68`.
- `export/export-reuse.ts:72`: `ZOOM_COMPOSE_REVISION = "zoom6-smoothed-follow"`.

## Scope

In scope:

- A warped ease with a fast start and a long settle, used by the ramp-in, the ramp-out and the hand-off.
- New ramp durations and warp amounts per preset.
- `ZOOM_COMPOSE_REVISION` bump.
- Updating the tests listed below to the new curve.

Out of scope:

- Follow behaviour, `followOmega` and `deadzone` values (issue 02).
- Detection, scale, merging (issues 03 and 04).
- `MAX_RAMP_SHARE`, `motionRamps`, the timeline lane drawing (they read the new durations unchanged).

## Design

Files to touch:

| Action | Path (under `apps/kaipu-record/src/renderer/src/features/video-editor/`) | Change                                                                                                                                                           |
| ------ | ------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Modify | `zoom/zoom-model.ts:68-75`                                               | Add `inWarp` and `outWarp` to every profile and to the `satisfies` type; change the ramp durations (table below). Keep `followOmega` and `deadzone` as they are. |
| Modify | `zoom/camera-path.ts:80-83`                                              | Add `export function easeWarp(x: number, k: number): number` right after `ease`.                                                                                 |
| Modify | `zoom/camera-path.ts:104-123` (`planOf`, `Plan`)                         | Add `inWarp: number; outWarp: number` to `Plan`, filled from `profile.inWarp` / `profile.outWarp`.                                                               |
| Modify | `zoom/camera-path.ts:273`                                                | `ease((t - t0) / (t1 - t0))` → `easeWarp((t - t0) / (t1 - t0), to.inWarp)`                                                                                       |
| Modify | `zoom/camera-path.ts:284`                                                | `ease((t - cur.start) / cur.rampIn)` → `easeWarp((t - cur.start) / cur.rampIn, cur.inWarp)`                                                                      |
| Modify | `zoom/camera-path.ts:305`                                                | `1 - ease((t - rampOutStart) / cur.rampOut)` → `1 - easeWarp((t - rampOutStart) / cur.rampOut, cur.outWarp)`                                                     |
| Modify | `export/export-reuse.ts:72`                                              | `"zoom6-smoothed-follow"` → `"zoom7-warped-ramps"`                                                                                                               |

New profiles (`followOmega` and `deadzone` unchanged in this issue):

| Preset      | `rampInSec` | `rampOutSec` | `inWarp` | `outWarp` |
| ----------- | ----------- | ------------ | -------- | --------- |
| `quick`     | `0.7`       | `0.55`       | `0.3`    | `0.5`     |
| `smooth`    | `1.05`      | `0.8`        | `0.3`    | `0.5`     |
| `cinematic` | `1.35`      | `1.05`       | `0.3`    | `0.5`     |

Contract:

```ts
/** `ease` on a warped clock: x + k·x·(1 − x). k = 0 is `ease`; k > 0 moves the fastest moment
 * earlier (k 0.3 → ~0.40 of the ramp, k 0.5 → ~0.35). Exact rest and zero acceleration at both
 * ends; the warp is smooth, so jerk stays finite. Valid for 0 ≤ k < 1. */
export function easeWarp(x: number, k: number): number {
  const c = clamp(x, 0, 1);
  return ease(c + k * c * (1 - c));
}
```

Leave `ease` in place: `easeWarp` calls it.

| Edge case                                                 | Expected behavior                                                                                                                                                 |
| --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `x ≤ 0` or `x ≥ 1`                                        | `easeWarp` returns exactly `0` or `1` (clamp)                                                                                                                     |
| `k = 0`                                                   | `easeWarp(x, 0) === ease(x)` for every `x`                                                                                                                        |
| A segment shorter than its preset's ramps                 | `motionRamps` still scales both ramps to 85% of the block (unchanged)                                                                                             |
| A saved session with a legacy `smoothing` and no `preset` | `resolveMotionPreset` maps it as today; it gets the new values                                                                                                    |
| Incremental rebuild                                       | `REACH_BEFORE_START` (`camera-path.ts:393`) is derived from `MOTION_PROFILES`, so it follows automatically; `camera-path-incremental.test.ts` must pass unchanged |

Decisions: warped quintic, settled. Rejected: Gemini's `quintic(x^α)`. It has the same early peak,
but its jerk is infinite at `x = 0`, and that breaks the bounded-acceleration test at
`camera-path.test.ts:165`. A prototype of this design on 2026-12-09 passed that test unchanged.

## Acceptance criteria

- [ ] **AC1** (mechanical) `MOTION_PROFILES` holds exactly the table above — test `returns the preset's own ramps when the segment is long enough` in `zoom/zoom-model.test.ts:48` expects `{ rampIn: 1.05, rampOut: 0.8 }` (smooth), `{ rampIn: 0.7, rampOut: 0.55 }` (quick), `{ rampIn: 1.35, rampOut: 1.05 }` (cinematic).
- [ ] **AC2** (mechanical) `does not scale a segment whose ramps already leave 15% plateau` in `zoom/zoom-model.test.ts:61`: change its segment from `end: 1.53` (`:62`) to `end: 2.18` (smallest block where 0.85 × end ≥ 1.85) and expects `rampIn` `1.05`, `rampOut` `0.8`.
- [ ] **AC3** (mechanical) New `describe("easeWarp")` in `zoom/camera-path.test.ts` with these tests:
  - returns 0 and 1 at the ends;
  - is strictly increasing on 100 evenly spaced points;
  - equals `ease` when `k = 0`, checked through `easeWarp(x, 0)` at 11 points against the quintic `6x⁵ − 15x⁴ + 10x³` written out in the test (`ease` is not exported), with `toBeCloseTo(expected, 12)`;
  - slope test: for `i = 0..999`, `x = i / 1000` and `slope = (easeWarp(x + 0.001, k) - easeWarp(x, k)) * 1000`. For `k = 0.5`, the `x` of the largest slope falls at `x ∈ [0.32, 0.38]`;
  - with the same loop, for `k = 0.3` it falls at `x ∈ [0.37, 0.43]`.
- [ ] **AC4** (mechanical) `interpolates the scale in log space: a 4x zoom is 2x halfway` (`camera-path.test.ts:122`) is renamed `interpolates the scale in log space along the warped ramp`. Today it reads `path.scale[78]` (t = 1.30 s), which was the ramp's midpoint only with the old 0.62 s ramp. Replace both `path.scale[78]` assertions with one: `const { rampIn } = motionRamps(s); expect(cameraAt(path, s.start + rampIn / 2).scale).toBeCloseTo(Math.exp(Math.log(4) * easeWarp(0.5, MOTION_PROFILES.smooth.inWarp)), 2);`. The 4 s segment is long enough that `motionRamps` keeps the full 1.05 s ramp.
- [ ] **AC5** (mechanical) `zooms out inside the block, over the preset's ramp` (`camera-path.test.ts:115`): its second assertion (`toBeCloseTo(Math.SQRT2, 2)` at `fixed.end - rampOut / 2`) expects `Math.exp(Math.log(2) * (1 - easeWarp(0.5, MOTION_PROFILES.smooth.outWarp)))` instead, precision `2`. The `fixed` segment's scale is 2. The first assertion stays.
- [ ] **AC6** (mechanical) `reports d(ln scale)/dt: the quintic's peak rate halfway up the ramp` (`camera-path.test.ts:428`) is renamed `reports d(ln scale)/dt peaking before the middle of the ramp`. Delete its `toBeCloseTo((Math.log(4) * 1.875) / rampIn, 1)` line (`camera-path.test.ts:430`), which encodes the symmetric quintic. Add: `cameraVelocityAt(path, s.start + 0.4 * rampIn).vLogScale` is greater than the same at `s.start + 0.5 * rampIn` and at `s.start + 0.25 * rampIn`. Keep its `vx > 0` and `|vy| < 1e-6` checks, still read at `s.start + rampIn / 2`.
- [ ] **AC7** (mechanical) `ZOOM_COMPOSE_REVISION === "zoom7-warped-ramps"`. `export/export-reuse.test.ts:325-326` reads the constant and passes unchanged.
- [ ] **AC8** (mechanical) `camera-path.test.ts:165` (`has a bounded, continuous acceleration across the whole ramp`) and every test in `camera-path-incremental.test.ts` pass without edits.

## Verification

```sh
cd apps/kaipu-record
bunx vitest run src/renderer/src/features/video-editor src/renderer/src/pages/video-editor
bun run check-types
bunx oxlint .
bunx oxfmt --check .
```

Add `easeWarp` to the existing `./camera-path` import at the top of `camera-path.test.ts` (`:3`), and `MOTION_PROFILES` to the `./zoom-model` import (`:15`).

Before the fix, the AC3 `easeWarp` tests fail (the import is `undefined`, so calling it throws), and AC1 fails with `expected { rampIn: 0.62, … }`. After it, every command exits `0`.

Then measure O5, O6 and O7 with the command in `outcomes.md`, on all three fixtures. They must hold: `medianRampInSeconds ≥ 0.70`, `medianRampOutSeconds` below `medianRampInSeconds`, and `medianRampOutPeakAt ≤ 0.45`. Paste the JSON into the PR's Evidence section.

## Stop and escalate if

- `camera-path.ts:80-83`, `:273`, `:284` or `:305` do not contain the `ease(...)` calls quoted above.
- `camera-path.test.ts:165` or any `camera-path-incremental.test.ts` test fails after the change.
- A test outside AC1–AC6 fails anywhere in the Verification command. A prototype of the whole plan showed no other failure.
- Any O5–O7 target fails on any fixture.
- The acceleration bound in `camera-path.test.ts:165` fails after the change.
