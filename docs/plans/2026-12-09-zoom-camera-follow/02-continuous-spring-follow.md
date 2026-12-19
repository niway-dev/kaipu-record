# 02 — The camera follows the pointer from the first frame of the zoom

Priority `P0` · Depends on `01` · Branch `feat/zoom-follow-02-continuous-follow`

## Problem

While zoomed in, the camera mostly sits still. Two rules in the simulation cause it:

1. **Wide deadzone.** In a follow segment, the camera target moves only when the pointer leaves a box
   that is 50–65% of the visible half-window (`deadzone`). Normal pointing inside the zoomed view
   never moves the camera.
2. **No follow during the zoom-in.** The ramp-in aims at a frozen entry point. Following starts only
   after the ramp-in ends, and the zoom-out freezes the spring altogether.

Measured on the base: the camera moves on 21–22% of the fully zoomed frames where the pointer moves
(outcome O1). In the exported video it pans 0.06 times per second; Screenflare pans 1.20 (O8).

Verified on `ec734142a` (`apps/kaipu-record/src/renderer/src/features/video-editor/zoom/`):

- `zoom-model.ts:69-71`: `deadzone: 0.5 / 0.58 / 0.65` and `followOmega: 7.5 / 4.5 / 3`.
- `camera-path.ts:121`: `deadzone: profile.deadzone * half`.
- `camera-path.ts:233-241` (`enter`): snaps `fx, fy, tx, ty` to `entryFocus` and zeroes the velocity.
- `camera-path.ts:282-285`: ramp-in branch, `[fxNow, fyNow] = entryFocus(cur, track)`; `enter` is not called.
- `camera-path.ts:287-302`: plateau. Deadzone box at `:294-297`, clamp at `:298-299`, spring at `:301-302`.
- `camera-path.ts:304-306`: ramp-out. The spring is not stepped, so the focus is frozen at its last plateau value.
- `camera-path.ts:307`: `[fxNow, fyNow] = cur.fixed ? entryFocus(cur, track) : [fx, fy]`.

## Scope

In scope:

- `deadzone` set to `0` on every preset, and new `followOmega` values.
- Following during the ramp-in of a follow segment, starting from its entry point.
- During the ramp-out: the target stops updating, but the spring keeps stepping toward it.
- Rewriting the follow-mode tests listed below.

Out of scope:

- Fixed segments (`cur.fixed`). They still lock on `entryFocus`, unchanged.
- The hand-off branch between chained segments (`camera-path.ts:268-278`). It keeps blending leans.
- Ramp shape (issue 01), detection and scale (issues 03 and 04).
- Removing the `deadzone` field. It stays in the type at value `0`, so a later round can tune it without a migration.

## Design

Files to touch (under `apps/kaipu-record/src/renderer/src/features/video-editor/zoom/`):

| Action | Path                                               | Change                                                                                                                                          |
| ------ | -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Modify | `zoom-model.ts:69-71`                              | `deadzone` → `0` on all three presets. `followOmega`: quick `5`, smooth `3.2`, cinematic `2.2`. Ramp and warp values stay as issue 01 set them. |
| Modify | `camera-path.ts:280-307` (the non-hand-off branch) | Restructure it as described below.                                                                                                              |
| Modify | `../export/export-reuse.ts:72`                     | `ZOOM_COMPOSE_REVISION` → `"zoom8-continuous-follow"` (issue 01 set `"zoom7-warped-ramps"`)                                                     |

New shape of the branch `else if (cur && cur.start <= t)`:

```ts
enter(cur); // now called from the first frame of the segment, not only after the ramp-in;
// `enter` already returns early when `activeId === cur.id` (`camera-path.ts:234`), so it snaps once
const rampOutStart = cur.end - cur.rampOut;
let u: number;
if (t < cur.start + cur.rampIn) u = easeWarp((t - cur.start) / cur.rampIn, cur.inWarp);
else if (t < rampOutStart) u = 1;
else u = 1 - easeWarp((t - rampOutStart) / cur.rampOut, cur.outWarp);

if (!cur.fixed) {
  if (t < rampOutStart) {
    // the existing pointer sample + deadzone + clamp block (`:291-300`), unchanged;
    // with deadzone 0 it sets tx/ty to the clamped pointer
  }
  // the spring steps on every frame this branch handles, the ramp-out included;
  // (frames in the hand-off branch, `if (from && to)`, are unchanged and do not step it)
  // during the ramp-out the target (tx, ty) is frozen, so the camera settles
  [fx, vx] = springStep(fx, vx, tx, cur.followOmega, dt);
  [fy, vy] = springStep(fy, vy, ty, cur.followOmega, dt);
}
const [fxNow, fyNow] = cur.fixed ? entryFocus(cur, track) : [fx, fy];
```

Keep the deadzone comparison code. With `deadzone = 0` it reduces to `tx = q.x`, `ty = q.y`.

| Edge case                                         | Expected behavior                                                                                                                                                                                                              |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Follow segment with an anchor                     | The camera starts at the anchor (`enter` → `entryFocus`) and springs toward the pointer from the first frame of the ramp-in                                                                                                    |
| Follow segment, no cursor track                   | `sampleCursor` is never reached (`track` null); target stays at `entryFocus` = centre. `a follow segment without a cursor track zooms on the frame centre` (`camera-path.test.ts:222`) passes unchanged                        |
| Pointer off the display                           | `isOnDisplay(q)` false → target unchanged (existing test `ignores a pointer that leaves the display…` passes unchanged)                                                                                                        |
| Segment entered through a hand-off                | The hand-off branch runs during `to`'s ramp-in. At `t >= to.start + to.rampIn` the new branch calls `enter(to)`, which snaps to `entryFocus(to)`, the same point the hand-off ended on. No jump                                |
| Incremental rebuild from a checkpoint             | The checkpoint already stores `fx, fy, vx, vy, tx, ty` and `activeId`; nothing to add. `camera-path-incremental.test.ts` must pass unchanged                                                                                   |
| Chained segments (gap ≤ `CAMERA.chainGapSeconds`) | During a hand-off (`camera-path.ts:261-278`) the camera blends from one segment's lean to the next and does not follow the pointer. This is unchanged and out of scope. Following resumes when the next segment's ramp-in ends |
| Fixed segment                                     | Same output as before this issue, except for the curve change from issue 01                                                                                                                                                    |

Alternative, if the owner vetoes the default (see the overview's decisions table): a small deadzone of `0.2 × half`. It would hide
pointer jitter, but the camera would still ignore small pointing moves, and that is the complaint. The
cursor track the camera reads is already smoothed (`use-camera-path.ts:39-42`).

## Tests this change breaks (measured)

Dry run on 2026-12-09: this issue's production change was applied on top of the previous issues, and the
Verification command was run before any test edit. Exactly these tests failed. The acceptance
criteria below fix every one of them, and no other test may fail:

- `camera-path.test.ts > tracks the pointer when it leaves the deadzone (AC3)`
- `camera-path.test.ts > aims once at the cursor where the zoom-in is going, and never turns back during it (AC4)`
- `camera-path.test.ts > uses the anchor, when the segment has one, as its first aim (AC5)`

`ignores pointer motion inside the deadzone` keeps passing after the production change. Its 0.02 pointer wiggle moves the camera by less than its `toBeCloseTo(0.5, 3)` tolerance. AC2 still rewrites it, because its title states the old rule. Red before green is measured: with issue 01's code, AC2, AC3, AC4 and AC6 fail.

The verified result of this issue (production code and tests) is
[`reference/02.patch`](./reference/02.patch). It applies on the previous issue's result with
`git apply`. Build from the acceptance criteria. Use the patch to compare, or when a criterion and the
code disagree.

## Acceptance criteria

- [ ] **AC1** (mechanical) `MOTION_PROFILES` has `deadzone: 0` on every preset and `followOmega` `5 / 3.2 / 2.2` (quick / smooth / cinematic). `ZOOM_COMPOSE_REVISION === "zoom8-continuous-follow"`.
- [ ] **AC2** (judgment) `ignores pointer motion inside the deadzone` (`camera-path.test.ts:232`) becomes `moves with a small pointer motion`. Same track. Assert `cameraAt(path, 3.1).cx` is not close to `0.5`, i.e. `Math.abs(cx - 0.5) > 1e-5`.
- [ ] **AC3** (mechanical) `tracks the pointer when it leaves the deadzone` (`camera-path.test.ts:242`) is renamed `tracks the pointer`, and expects `cameraAt(path, 6).cx` `toBeCloseTo(0.7, 2)`.
- [ ] **AC4** (judgment) `aims once at the cursor where the zoom-in is going, and never turns back during it` (`camera-path.test.ts:252`) is replaced by `follows the pointer during the zoom-in`: track `{ t: [0, 9000], x: [0.3, 0.3], y: [0.5, 0.5] }`, segment `seg({ start: 1, end: 8, anchor: { x: 0.6, y: 0.5 }, preset: "smooth" })`. Assert `cameraAt(path, s.start + rampIn).cx < 0.45`.
- [ ] **AC5** (mechanical) `uses the anchor, when the segment has one, as its first aim` (`camera-path.test.ts:273`) keeps its track and segment. After issue 01 its assertion reads `cameraAt(path, s.start + rampIn - 1 / FPS).cx` `toBeCloseTo(0.3, 3)`. Replace it with an earlier check: `cameraAt(path, s.start + 0.25 * rampIn).cx < 0.5`. The camera is still leaning toward the anchor (0.3) and has not yet reached the target. The pointer is at 0.9, so the target is clamped to `1 - half` = 0.75.
- [ ] **AC6** (judgment) New test `keeps settling during the zoom-out toward the target it had when the zoom-out began`. Setup: `s = seg({ start: 1, end: 8, preset: "smooth" })`, `rampOutStart = s.end - motionRamps(s).rampOut`, and two tracks.
  - `sampleCursor` interpolates linearly between keyframes, so every jump is two keyframes 1 ms apart. With `R = rampOutStart * 1000`:
  - Track A: `t: [0, R - 100, R - 99, 9000]`, `x: [0.3, 0.3, 0.7, 0.7]`.
  - Track B: `t: [0, R - 100, R - 99, R + 50, R + 51, 9000]`, `x: [0.3, 0.3, 0.7, 0.7, 0.1, 0.1]`.
  - `y` is `0.5` at every keyframe.
  - Helper: `const n = (p, t) => { const c = cameraAt(p, t); return (c.cx - 0.5) / (0.5 * (1 - 1 / c.scale)); }`. This is the normalised lean. It rises when the focus moves right (`lean`, `camera-path.ts:148-151`).
  - Assert (1): for every `t` from `rampOutStart` to `rampOutStart + 0.5 * rampOut` in steps of 0.05, `cameraAt(pathA, t).cx` equals `cameraAt(pathB, t).cx` to 6 digits. The target is frozen, so the pointer moving away changes nothing.
  - Assert (2): `n(pathA, rampOutStart + 0.4 * rampOut) > n(pathA, rampOutStart + 0.1 * rampOut) + 1e-3`. The spring keeps moving toward 0.7.
  - Before the change, (2) fails: the focus is frozen, so `n` is constant.
  - `freezes the focus while zooming out instead of chasing a fleeing pointer` (`camera-path.test.ts:281`) passes unchanged.
- [ ] **AC7** (mechanical) Every test in `camera-path-incremental.test.ts` passes with no edits.

## Verification

```sh
cd apps/kaipu-record
bunx vitest run src/renderer/src/features/video-editor src/renderer/src/pages/video-editor
bun run check-types
bunx oxlint .
bunx oxfmt --check .
```

Run AC2–AC6 before the code change: AC2, AC3, AC4 and AC6 must fail (the camera does not move). After
the change, every command exits `0`.

Do not gate on O1 (`followShare`) here. Most auto zooms are still `fixed` until issue 03, so O1
cannot reach its target at this layer. Issue 03 measures it.

## Stop and escalate if

- `camera-path.ts:280-307` does not match the structure quoted in Problem, for example because issue 01 left it different.
- Any `camera-path-incremental.test.ts` test fails. That means the checkpoint state no longer reproduces a full build.
- `pointerVisibleShare` (N1 in `outcomes.md`) falls below `0.97` on any fixture.
- A test not listed in "Tests this change breaks" fails, or a listed test still fails after its criterion.
