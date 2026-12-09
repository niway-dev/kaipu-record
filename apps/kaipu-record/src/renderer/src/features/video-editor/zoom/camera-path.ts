/**
 * Camera model. Preview scrubbing and export must agree frame for frame, so the whole
 * camera is SIMULATED ONCE over the source timeline at a fixed step (`CAMERA.fps`) from
 * t = 0, and every consumer samples the resulting path with `cameraAt(path, t)`.
 *
 * Same inputs → same Float32Arrays → identical preview and export. Recompute the
 * path whenever `segments` (or the track/duration) change; ~1 ms per minute of video.
 *
 * Coordinates: (cx, cy) is the normalized CENTER of the visible window; `scale` is the
 * magnification (1 = whole frame). The visible window is 1/scale of the frame on each
 * axis, so it always keeps the frame's aspect ratio.
 *
 * The model is OPTICAL, not three springs fighting a clamp. Inside a segment the zoom
 * level is an envelope `u(t)` (quintic ramp in, plateau, quintic ramp out; durations
 * from the segment's motion preset) and
 *
 *   scale = S ^ u                                    (equal magnification speed per ms)
 *   cx    = 0.5 + lean * 0.5 * (1 - 1 / scale)       (lean in [-1, 1])
 *
 * where `lean` is where the focus sits inside the room the window has at full zoom.
 * |cx - 0.5| <= 0.5 * (1 - 1 / scale) holds at every instant by construction, so the
 * window cannot leave the frame and nothing is ever clamped mid-flight. The camera is at
 * exact rest (0.5, 0.5, 1) outside `[start, end]`: there is no anticipation and no tail.
 * Only the follow-mode focus is state (a pan spring behind a deadzone, frozen while
 * zooming out); two segments less than CAMERA.chainGapSeconds apart hand off directly.
 */
import { type CursorTrack, isOnDisplay, sampleCursor } from "@shared/cursor-track";
import {
  MOTION_PROFILES,
  motionRamps,
  resolveMotionPreset,
  ZOOM_LIMITS,
  type ZoomSegment,
} from "./zoom-model";

export const CAMERA = {
  /** Simulation + sampling rate of the path. */
  fps: 60,
  /** Segments this close (or touching) hand the camera from one to the next without resting. */
  chainGapSeconds: 0.15,
} as const;

/** Below this rate (normalized units, or ln-scale, per second) the camera counts as still. */
const MOTION_EPSILON = 1e-3;

export interface CameraPath {
  fps: number;
  cx: Float32Array;
  cy: Float32Array;
  scale: Float32Array;
}

export interface CameraVelocity {
  /** Normalized screen units per second. */
  vx: number;
  vy: number;
  /** Fractional magnification rate per second: d(ln scale)/dt. */
  vLogScale: number;
}

export interface CameraState {
  cx: number;
  cy: number;
  scale: number;
}

export interface CropRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
const lerp = (a: number, b: number, k: number): number => a + (b - a) * k;

/**
 * One exact step of a critically damped spring toward `goal` (stable for any dt,
 * never overshoots from rest). Returns [position, velocity].
 */
export function springStep(
  x: number,
  v: number,
  goal: number,
  omega: number,
  dt: number,
): [number, number] {
  const d = x - goal;
  const k = (v + omega * d) * dt;
  const e = Math.exp(-omega * dt);
  return [goal + (d + k) * e, (v - omega * k) * e];
}

/** Quintic S-curve: zero velocity and acceleration at both ends, exactly 0 and 1 there. */
function ease(x: number): number {
  const c = clamp(x, 0, 1);
  return c * c * c * (c * (c * 6 - 15) + 10);
}

/** What the simulation needs of a segment, resolved once per build. */
interface Plan {
  id: string;
  start: number;
  end: number;
  /** Target magnification, within [1, maxScale]. */
  scale: number;
  /** ln(scale). */
  ln: number;
  /** Half of the visible window at full zoom. */
  half: number;
  fixed: boolean;
  anchor: { x: number; y: number } | null;
  rampIn: number;
  rampOut: number;
  followOmega: number;
  /** Deadzone half-width, in frame units, at full zoom. */
  deadzone: number;
}

function planOf(seg: ZoomSegment): Plan {
  const profile = MOTION_PROFILES[resolveMotionPreset(seg)];
  const scale = clamp(seg.scale, 1, ZOOM_LIMITS.maxScale);
  const half = 0.5 / scale;
  const { rampIn, rampOut } = motionRamps(seg);
  return {
    id: seg.id,
    start: seg.start,
    end: seg.end,
    scale,
    ln: Math.log(scale),
    half,
    fixed: seg.mode === "fixed",
    anchor: seg.anchor,
    rampIn,
    rampOut,
    followOmega: profile.followOmega,
    deadzone: profile.deadzone * half,
  };
}

/** True when `b` opens within the chaining gap after `a` closes (or touches it). */
const isChained = (a: Plan, b: Plan): boolean => {
  const gap = b.start - a.end;
  return gap >= 0 && gap <= CAMERA.chainGapSeconds + 1e-9;
};

/**
 * Where a segment first aims the camera, as a point inside the room its window has at full
 * zoom: its anchor if it has one (a fixed zoom's lock point, a follow zoom's detected
 * focus); otherwise, for follow, the pointer halfway up the zoom-in (never mid-flight
 * before the block opens); otherwise the frame centre.
 */
function entryFocus(p: Plan, track: CursorTrack | null): [number, number] {
  let x = 0.5;
  let y = 0.5;
  if (p.anchor) {
    x = p.anchor.x;
    y = p.anchor.y;
  } else if (!p.fixed && track) {
    const q = sampleCursor(track, (p.start + p.rampIn * 0.5) * 1000);
    if (q && isOnDisplay(q)) {
      x = q.x;
      y = q.y;
    }
  }
  return [clamp(x, p.half, 1 - p.half), clamp(y, p.half, 1 - p.half)];
}

/** Where `focus` sits in the room the window has at `scale`: -1 is one edge, 1 the other. */
function lean(focus: number, scale: number): number {
  const room = 0.5 * (1 - 1 / scale);
  return room > 0 ? clamp((focus - 0.5) / room, -1, 1) : 0;
}

/** A stretch of the path where the camera sits at EXACT rest — centre (0.5, 0.5), scale 1 —
 * with no segment open and no hand-off running. Every piece of simulation state is reset
 * there, so a run is a seam where a simulation can be resumed or spliced exactly. */
interface RestRun {
  start: number;
  end: number;
}

/**
 * The whole simulation state every CHECKPOINT_STEPS steps, so a rebuild can resume in the
 * middle of a zoom (an edge drag on a 13-minute block re-simulates the moved edge, not the
 * block). Slot j holds the state right after index j * CHECKPOINT_STEPS - 1; slot 0 is
 * unused (a resume from 0 is a fresh start). Per slot, STATE_FIELDS numbers in `data`:
 * the follow focus (fx, fy), its velocity (vx, vy) and its target (tx, ty) — plus the
 * segment that focus belongs to in `ids`.
 */
interface Checkpoints {
  data: Float64Array;
  ids: (string | null)[];
}

const CHECKPOINT_STEPS = 60;
const STATE_FIELDS = 6;

/** A built path plus what an incremental rebuild needs to reuse it. */
export interface CameraBuild {
  path: CameraPath;
  segments: ZoomSegment[];
  track: CursorTrack | null;
  sourceDurationSeconds: number;
  rests: RestRun[];
  checkpoints: Checkpoints;
}

interface Splice {
  prev: CameraBuild;
  /** Splicing is only allowed from this index on: no changed segment reaches it. */
  fromIndex: number;
}

/**
 * The simulation itself. Runs from `i0` — 0, or a checkpoint boundary resumed from the
 * state stored in `checkpoints` slot `i0 / CHECKPOINT_STEPS` — to the end, or until it
 * settles into a rest run that `splice.prev` also had: from there on the old path is the
 * new path, so it is copied instead of simulated. `run` is the rest run already open at
 * `i0 - 1`, if any.
 */
function simulate(
  sorted: ZoomSegment[],
  track: CursorTrack | null,
  out: CameraPath,
  rests: RestRun[],
  checkpoints: Checkpoints,
  i0: number,
  openRun: RestRun | null,
  splice: Splice | null,
): void {
  const n = out.scale.length;
  const fps = out.fps;
  const dt = 1 / fps;
  const cxOut = out.cx;
  const cyOut = out.cy;
  const scaleOut = out.scale;
  const plans = sorted.map(planOf);
  // `chainedToNext[j]`: segment j hands the camera straight to segment j + 1.
  const chainedToNext = plans.map((p, j) => j + 1 < plans.length && isChained(p, plans[j + 1]));
  // Index of the first segment that has not ended at `t`. It only walks forward, so
  // starting at 0 lands where an uninterrupted run from t = 0 would have it.
  let k = 0;

  const cp = checkpoints.data;
  const slot0 = (i0 / CHECKPOINT_STEPS) * STATE_FIELDS;
  const resumed = i0 > 0;
  // The follow focus of segment `activeId`: position, velocity, and the target it chases.
  let fx = resumed ? cp[slot0] : 0.5;
  let fy = resumed ? cp[slot0 + 1] : 0.5;
  let vx = resumed ? cp[slot0 + 2] : 0;
  let vy = resumed ? cp[slot0 + 3] : 0;
  let tx = resumed ? cp[slot0 + 4] : 0.5;
  let ty = resumed ? cp[slot0 + 5] : 0.5;
  let activeId: string | null = resumed ? checkpoints.ids[i0 / CHECKPOINT_STEPS] : null;
  let run: RestRun | null = openRun;

  /** Start following inside `p`: the focus takes its entry point, at rest. */
  const enter = (p: Plan): void => {
    if (activeId === p.id) return;
    [fx, fy] = entryFocus(p, track);
    tx = fx;
    ty = fy;
    vx = 0;
    vy = 0;
    activeId = p.id;
  };
  /** The lean of `p` when it lets go of the camera: its anchor, or its (frozen) focus. */
  const exitLean = (p: Plan): [number, number] => {
    const [ax, ay] = p.fixed || activeId !== p.id ? entryFocus(p, track) : [fx, fy];
    return [lean(ax, p.scale), lean(ay, p.scale)];
  };

  for (let i = i0; i < n; i++) {
    // `i / fps`, not `i * dt`: a block edge on a whole frame must land exactly on its step.
    const t = i / fps;
    while (k < plans.length && plans[k].end <= t) k++;
    const cur = k < plans.length ? plans[k] : null;
    const prev = k > 0 ? plans[k - 1] : null;

    let scale = 1;
    let leanX = 0;
    let leanY = 0;
    let resting = false;

    // A hand-off between two chained segments spans from the first's ramp-out start to
    // the second's ramp-in end: scale (in log space) and lean cross-fade along one curve.
    let from: Plan | null = null;
    let to: Plan | null = null;
    if (prev && cur && chainedToNext[k - 1] && t < cur.start + cur.rampIn) {
      from = prev;
      to = cur;
    } else if (cur && cur.start <= t && chainedToNext[k] && t >= cur.end - cur.rampOut) {
      enter(cur);
      from = cur;
      to = plans[k + 1];
    }

    if (from && to) {
      const t0 = from.end - from.rampOut;
      const t1 = to.start + to.rampIn;
      const e = t1 > t0 ? ease((t - t0) / (t1 - t0)) : 1;
      const [ax, ay] = exitLean(from);
      const [bx, by] = (([x, y]) => [lean(x, to.scale), lean(y, to.scale)])(entryFocus(to, track));
      scale = Math.exp(lerp(from.ln, to.ln, e));
      leanX = lerp(ax, bx, e);
      leanY = lerp(ay, by, e);
    } else if (cur && cur.start <= t) {
      let u: number;
      let fxNow: number;
      let fyNow: number;
      if (t < cur.start + cur.rampIn) {
        // Zoom-in: aimed once, at the entry point; the pointer's wake is not followed.
        u = ease((t - cur.start) / cur.rampIn);
        [fxNow, fyNow] = entryFocus(cur, track);
      } else {
        enter(cur);
        const rampOutStart = cur.end - cur.rampOut;
        if (t < rampOutStart) {
          u = 1;
          if (!cur.fixed) {
            const q = track ? sampleCursor(track, t * 1000) : null;
            // An off-display sample (x = 1.4, or the -1 marker) says nothing about the
            // action: clamping it to the edge would drag the camera there.
            if (q && isOnDisplay(q)) {
              // The deadzone is measured from the current TARGET, not from the focus:
              // the focus is still easing toward the target, so measuring from it would
              // re-trigger on every step and defeat the deadzone.
              if (q.x > tx + cur.deadzone) tx = q.x - cur.deadzone;
              else if (q.x < tx - cur.deadzone) tx = q.x + cur.deadzone;
              if (q.y > ty + cur.deadzone) ty = q.y - cur.deadzone;
              else if (q.y < ty - cur.deadzone) ty = q.y + cur.deadzone;
              // The target stays where the window can actually go, so the spring never
              // winds up behind the frame edge.
              tx = clamp(tx, cur.half, 1 - cur.half);
              ty = clamp(ty, cur.half, 1 - cur.half);
            }
            [fx, vx] = springStep(fx, vx, tx, cur.followOmega, dt);
            [fy, vy] = springStep(fy, vy, ty, cur.followOmega, dt);
          }
        } else {
          // Zoom-out: the focus is frozen, the camera never chases a fleeing pointer.
          u = 1 - ease((t - rampOutStart) / cur.rampOut);
        }
        [fxNow, fyNow] = cur.fixed ? entryFocus(cur, track) : [fx, fy];
      }
      scale = Math.pow(cur.scale, u);
      leanX = lean(fxNow, cur.scale);
      leanY = lean(fyNow, cur.scale);
    } else {
      resting = true;
      activeId = null;
      fx = fy = tx = ty = 0.5;
      vx = vy = 0;
    }

    const room = 0.5 * (1 - 1 / scale);
    cxOut[i] = 0.5 + leanX * room;
    cyOut[i] = 0.5 + leanY * room;
    scaleOut[i] = scale;

    if ((i + 1) % CHECKPOINT_STEPS === 0) {
      const j = (i + 1) / CHECKPOINT_STEPS;
      const o = j * STATE_FIELDS;
      cp[o] = fx;
      cp[o + 1] = fy;
      cp[o + 2] = vx;
      cp[o + 3] = vy;
      cp[o + 4] = tx;
      cp[o + 5] = ty;
      checkpoints.ids[j] = activeId;
    }

    if (!resting) {
      if (run) run.end = i;
      run = null;
      continue;
    }
    if (!run) {
      run = { start: i, end: n };
      rests.push(run);
    }
    if (splice && i >= splice.fromIndex) {
      const old = runAt(splice.prev.rests, i);
      if (old) {
        // Both paths are at exact rest with all state reset, and every segment from
        // here on is the same: the rest of the old path IS the rest of this one.
        run.end = old.end;
        const from = i + 1;
        cxOut.set(splice.prev.path.cx.subarray(from), from);
        cyOut.set(splice.prev.path.cy.subarray(from), from);
        scaleOut.set(splice.prev.path.scale.subarray(from), from);
        for (const r of splice.prev.rests) if (r.start > old.start) rests.push({ ...r });
        // Slots after index i hold the same states too.
        const firstSlot = Math.floor(from / CHECKPOINT_STEPS) + 1;
        const prevCp = splice.prev.checkpoints;
        cp.set(prevCp.data.subarray(firstSlot * STATE_FIELDS), firstSlot * STATE_FIELDS);
        for (let j = firstSlot; j < prevCp.ids.length; j++) checkpoints.ids[j] = prevCp.ids[j];
        return;
      }
    }
  }
}

/** The rest run covering index `i`, by binary search over runs sorted by `start`. */
function runAt(rests: RestRun[], i: number): RestRun | null {
  let lo = 0;
  let hi = rests.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const r = rests[mid];
    if (i < r.start) hi = mid - 1;
    else if (i >= r.end) lo = mid + 1;
    else return r;
  }
  return null;
}

function emptyPath(sourceDurationSeconds: number): CameraPath {
  const fps = CAMERA.fps;
  const n = Math.max(1, Math.ceil(sourceDurationSeconds * fps) + 1);
  return { fps, cx: new Float32Array(n), cy: new Float32Array(n), scale: new Float32Array(n) };
}

function emptyCheckpoints(n: number): Checkpoints {
  const slots = Math.floor(n / CHECKPOINT_STEPS) + 1;
  return { data: new Float64Array(slots * STATE_FIELDS), ids: new Array(slots).fill(null) };
}

const MAX_RAMP_OUT_SECONDS = Math.max(...Object.values(MOTION_PROFILES).map((p) => p.rampOutSec));
/** How far before a changed segment's start the path before it can differ: a hand-off. */
const REACH_BEFORE_START = CAMERA.chainGapSeconds + MAX_RAMP_OUT_SECONDS;

/** True when the segment is too short for its preset, so its ramps follow its length. */
function hasShortenedRamps(seg: ZoomSegment): boolean {
  return motionRamps(seg).rampIn < MOTION_PROFILES[resolveMotionPreset(seg)].rampInSec;
}

const sameAnchor = (a: ZoomSegment["anchor"], b: ZoomSegment["anchor"]): boolean =>
  a === b || (a !== null && b !== null && a.x === b.x && a.y === b.y);

const byStart = (segments: ZoomSegment[]): ZoomSegment[] =>
  [...segments].sort((a, b) => a.start - b.start);

/** Full simulation from t = 0, keeping the rest runs so a later edit can reuse it. */
export function buildCameraBuild(
  segments: ZoomSegment[],
  track: CursorTrack | null,
  sourceDurationSeconds: number,
): CameraBuild {
  const path = emptyPath(sourceDurationSeconds);
  const rests: RestRun[] = [];
  const checkpoints = emptyCheckpoints(path.scale.length);
  simulate(byStart(segments), track, path, rests, checkpoints, 0, null, null);
  return { path, segments, track, sourceDurationSeconds, rests, checkpoints };
}

export function buildCameraPath(
  segments: ZoomSegment[],
  track: CursorTrack | null,
  sourceDurationSeconds: number,
): CameraPath {
  return buildCameraBuild(segments, track, sourceDurationSeconds).path;
}

/**
 * Same result as `buildCameraBuild(segments, …)`, bit for bit, but reuses `prev` around
 * the segments that changed. An edge drag on one zoom of an hour-long take re-simulates
 * the stretch the edge moved over instead of all 194,000 steps:
 *
 *   - everything before the first index that can differ is copied, and the simulation
 *     resumes from the last checkpoint before it. For a segment whose END alone moved
 *     (and whose ramps keep their length) that index is where the earlier of the two
 *     ramp-outs begins; otherwise it is the earlier of its two starts, less the reach of
 *     a hand-off with the segment before it;
 *   - after the last changed segment, the simulation stops at the first rest run the old
 *     path also had (rest resets all state) and copies the old tail.
 *
 * "Changed" starts from reference identity: an edit replaces the segment object it
 * touches and keeps the others (zoom-edits.ts). A replaced object whose simulated fields
 * are all equal (an `origin` flip) changes nothing. A new track or duration rebuilds from
 * scratch.
 */
export function rebuildCameraPath(
  prev: CameraBuild | null,
  segments: ZoomSegment[],
  track: CursorTrack | null,
  sourceDurationSeconds: number,
): CameraBuild {
  if (!prev || prev.track !== track || prev.sourceDurationSeconds !== sourceDurationSeconds) {
    return buildCameraBuild(segments, track, sourceDurationSeconds);
  }
  const before = new Map(prev.segments.map((s) => [s.id, s]));
  let dirtyStart = Infinity;
  let dirtyEnd = -Infinity;
  const mark = (from: number, to: number): void => {
    dirtyStart = Math.min(dirtyStart, from);
    dirtyEnd = Math.max(dirtyEnd, to);
  };
  const seen = new Set<string>();
  for (const s of segments) {
    seen.add(s.id);
    const old = before.get(s.id);
    if (old === s) continue;
    if (!old) {
      mark(s.start - REACH_BEFORE_START, s.end);
      continue;
    }
    // The preset, not `smoothing`: two slider values on one preset move the camera alike.
    const sameButEnd =
      old.start === s.start &&
      old.scale === s.scale &&
      old.mode === s.mode &&
      resolveMotionPreset(old) === resolveMotionPreset(s) &&
      sameAnchor(old.anchor, s.anchor);
    if (sameButEnd && old.end === s.end) continue;
    const to = Math.max(old.end, s.end);
    // A moved end changes the ramp-out, and the ramps themselves when a segment is too
    // short for its preset (they scale with its length); nothing before that differs.
    const from =
      sameButEnd && !hasShortenedRamps(old) && !hasShortenedRamps(s)
        ? Math.min(old.end, s.end) - MAX_RAMP_OUT_SECONDS
        : Math.min(old.start, s.start) - REACH_BEFORE_START;
    mark(from, to);
  }
  for (const old of prev.segments) {
    if (!seen.has(old.id)) mark(old.start - REACH_BEFORE_START, old.end);
  }
  if (dirtyStart === Infinity) {
    // Nothing the simulation reads changed (a new array, or an `origin` flip).
    return { ...prev, segments };
  }

  const path = emptyPath(sourceDurationSeconds);
  const n = path.scale.length;
  const checkpoints = emptyCheckpoints(n);
  const fps = path.fps;
  // The last index before every change, with a step of margin for float rounding:
  // nothing up to it can differ.
  const keep = Math.floor(dirtyStart * fps) - 1;
  const slot = Math.max(0, Math.floor((keep + 1) / CHECKPOINT_STEPS));
  const i0 = slot * CHECKPOINT_STEPS;
  const rests: RestRun[] = [];
  let openRun: RestRun | null = null;
  if (i0 > 0) {
    path.cx.set(prev.path.cx.subarray(0, i0));
    path.cy.set(prev.path.cy.subarray(0, i0));
    path.scale.set(prev.path.scale.subarray(0, i0));
    checkpoints.data.set(prev.checkpoints.data.subarray(0, (slot + 1) * STATE_FIELDS));
    for (let j = 0; j <= slot; j++) checkpoints.ids[j] = prev.checkpoints.ids[j];
    for (const r of prev.rests) {
      if (r.start >= i0) break;
      const copy = { ...r };
      rests.push(copy);
      // A run still open at i0 - 1 continues in the resumed simulation.
      if (r.end >= i0) {
        copy.end = n;
        openRun = copy;
      }
    }
  }
  // From this index on every changed segment has ended, again with a step of margin.
  const fromIndex = Math.ceil(dirtyEnd * fps) + 1;
  simulate(byStart(segments), track, path, rests, checkpoints, i0, openRun, { prev, fromIndex });
  return { path, segments, track, sourceDurationSeconds, rests, checkpoints };
}

/** Camera at source time `t` (seconds), linearly interpolated between path steps. */
export function cameraAt(path: CameraPath, t: number): CameraState {
  const n = path.scale.length;
  const f = clamp(t * path.fps, 0, n - 1);
  const i = Math.floor(f);
  const j = Math.min(n - 1, i + 1);
  const k = f - i;
  return {
    cx: lerp(path.cx[i], path.cx[j], k),
    cy: lerp(path.cy[i], path.cy[j], k),
    scale: lerp(path.scale[i], path.scale[j], k),
  };
}

/** Normalized visible window for a camera state. */
export function cropRect(cam: CameraState): CropRect {
  const w = 1 / cam.scale;
  return { x: cam.cx - w / 2, y: cam.cy - w / 2, w, h: w };
}

/** True when the camera is (visually) not zoomed — lets preview/export take the fast path. */
export function isIdentity(cam: CameraState): boolean {
  return cam.scale < 1.001;
}

/** A fixed anchor clamped so a window of `scale` stays inside the frame. */
export function clampAnchor(
  anchor: { x: number; y: number },
  scale: number,
): { x: number; y: number } {
  const half = 0.5 / Math.max(1, scale);
  return { x: clamp(anchor.x, half, 1 - half), y: clamp(anchor.y, half, 1 - half) };
}

/**
 * Camera velocity at source time `t`, by a central difference over one path step on each
 * side of it (what a consumer such as motion blur or frame synthesis needs; the path
 * itself stays three Float32Arrays). `vx`/`vy` are normalized screen units per second,
 * `vLogScale` is d(ln scale)/dt.
 */
export function cameraVelocityAt(path: CameraPath, t: number): CameraVelocity {
  const h = 1 / path.fps;
  const a = cameraAt(path, t - h);
  const b = cameraAt(path, t + h);
  // The span is shorter than 2h at the ends of the path, where the time is clamped.
  const span =
    clamp(t + h, 0, (path.scale.length - 1) / path.fps) -
    clamp(t - h, 0, (path.scale.length - 1) / path.fps);
  if (span <= 0) return { vx: 0, vy: 0, vLogScale: 0 };
  return {
    vx: (b.cx - a.cx) / span,
    vy: (b.cy - a.cy) / span,
    vLogScale: (Math.log(b.scale) - Math.log(a.scale)) / span,
  };
}

/** True when the camera is panning or zooming at `t`, however slowly past a hair. */
export function isCameraMovingAt(path: CameraPath, t: number): boolean {
  const v = cameraVelocityAt(path, t);
  return (
    Math.abs(v.vx) > MOTION_EPSILON ||
    Math.abs(v.vy) > MOTION_EPSILON ||
    Math.abs(v.vLogScale) > MOTION_EPSILON
  );
}
