/**
 * Differential checks for the incremental camera path: after any sequence of edits,
 * `rebuildCameraPath` returns the same Float32Arrays, the same checkpoints and the same
 * rest runs, bit for bit, as a full `buildCameraBuild` of the same inputs.
 */
import { describe, expect, it } from "vitest";
import type { CursorTrack } from "@shared/cursor-track";
import {
  buildCameraBuild,
  buildCameraPath,
  type CameraBuild,
  type CameraPath,
  rebuildCameraPath,
} from "./camera-path";
import { ZOOM_MOTION_PRESETS, type ZoomSegment } from "./zoom-model";

/** Numbers per checkpoint slot (the follow focus, its velocity and target). */
const SLOT = 6;

/** Deterministic PRNG (mulberry32) so a failure reproduces from its seed. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randomTrack(r: () => number, duration: number): CursorTrack {
  const t: number[] = [];
  const x: number[] = [];
  const y: number[] = [];
  for (let ms = 0; ms < duration * 1000; ms += 50 + r() * 400) {
    t.push(ms);
    x.push(r() * 1.2 - 0.1); // a little outside the frame too: the sim clamps it
    y.push(r() * 1.2 - 0.1);
  }
  return {
    version: 1,
    display: { id: "1", width: 1600, height: 1000, scaleFactor: 2 },
    anchor: "exact",
    clicksAvailable: true,
    t,
    x,
    y,
    clicks: [],
  };
}

let nextId = 0;
function randomSegment(r: () => number, start: number, end: number): ZoomSegment {
  const fixed = r() < 0.3;
  return {
    id: `z${nextId++}`,
    start,
    end,
    scale: 1 + r() * 3.5, // sometimes past maxScale: the sim clamps it
    mode: fixed ? "fixed" : "follow",
    anchor: fixed && r() < 0.7 ? { x: r(), y: r() } : null,
    smoothing: Math.round(r() * 100),
    ...(r() < 0.4 ? { preset: ZOOM_MOTION_PRESETS[Math.floor(r() * 3)] } : {}),
    origin: "auto",
    trigger: "click",
  };
}

/** Non-overlapping segments with gaps of every size, including none at all. */
function randomSegments(r: () => number, duration: number): ZoomSegment[] {
  const out: ZoomSegment[] = [];
  let t = r() * 3;
  while (t < duration - 1) {
    const len = r() < 0.1 ? 20 + r() * 60 : 1 + r() * 8;
    const end = Math.min(duration, t + len);
    out.push(randomSegment(r, t, end));
    const gap = r() < 0.2 ? 0 : r() < 0.5 ? r() * 2 : r() * 25;
    t = end + gap;
  }
  return out;
}

/** One edit as the editor makes them: the touched segment is a new object, others kept. */
function randomEdit(r: () => number, segments: ZoomSegment[], duration: number): ZoomSegment[] {
  const sorted = [...segments].sort((a, b) => a.start - b.start);
  const kind = r();
  if (sorted.length === 0 || kind < 0.1) {
    // Add one in a free gap (or nowhere, if there is none).
    let lo = 0;
    for (const s of [...sorted, null]) {
      const hi = s ? s.start : duration;
      if (hi - lo > 1.2 && r() < 0.5) {
        const a = lo + r() * (hi - lo - 1.1);
        return [...segments, randomSegment(r, a, Math.min(hi, a + 1 + r() * (hi - a - 1)))];
      }
      if (s) lo = s.end;
    }
    return [...segments];
  }
  const i = Math.floor(r() * sorted.length);
  const s = sorted[i];
  const prevEnd = i > 0 ? sorted[i - 1].end : 0;
  const nextStart = i < sorted.length - 1 ? sorted[i + 1].start : duration;
  if (kind < 0.2) return segments.filter((x) => x !== s);
  if (kind < 0.25) return [...segments]; // no change, new array
  if (kind < 0.3) return segments.map((x) => (x === s ? { ...s, origin: "manual" } : x));
  let next: ZoomSegment;
  if (kind < 0.6) {
    // Edge drag, clamped between the neighbours and to a 1 s minimum.
    const end = Math.max(s.start + 1, Math.min(nextStart, s.end + (r() - 0.5) * 10));
    next = { ...s, end, origin: "manual" };
  } else if (kind < 0.8) {
    const start = Math.min(s.end - 1, Math.max(prevEnd, s.start + (r() - 0.5) * 10));
    next = { ...s, start, origin: "manual" };
  } else {
    const fixed = r() < 0.5;
    next = {
      ...s,
      scale: 1 + r() * 3,
      smoothing: Math.round(r() * 100),
      mode: fixed ? "fixed" : "follow",
      anchor: fixed && r() < 0.7 ? { x: r(), y: r() } : null,
    };
  }
  return segments.map((x) => (x === s ? next : x));
}

function firstDifference(a: CameraPath, b: CameraPath): string | null {
  if (a.scale.length !== b.scale.length) return `length ${a.scale.length} vs ${b.scale.length}`;
  for (let i = 0; i < a.scale.length; i++) {
    // Object.is: bit-level intent (and -0 vs 0 would show up).
    if (
      !Object.is(a.cx[i], b.cx[i]) ||
      !Object.is(a.cy[i], b.cy[i]) ||
      !Object.is(a.scale[i], b.scale[i])
    ) {
      return `index ${i}: (${a.cx[i]}, ${a.cy[i]}, ${a.scale[i]}) vs (${b.cx[i]}, ${b.cy[i]}, ${b.scale[i]})`;
    }
  }
  return null;
}

/**
 * Best of several runs, in ms. One sample can land on a GC pause or a JIT tier-up; the
 * minimum is the run with the least of that noise, on both sides of a ratio.
 */
function fastest(run: () => unknown, times = 5): number {
  let best = Infinity;
  for (let k = 0; k < times; k++) {
    const t0 = performance.now();
    run();
    best = Math.min(best, performance.now() - t0);
  }
  return best;
}

/**
 * The incremental build must equal the full one in everything a LATER rebuild reads, not
 * only in the path: a wrong checkpoint or rest run is invisible until it is resumed from.
 */
function buildDifference(a: CameraBuild, b: CameraBuild): string | null {
  const path = firstDifference(a.path, b.path);
  if (path) return `path ${path}`;
  const da = a.checkpoints.data;
  const db = b.checkpoints.data;
  if (da.length !== db.length) return "checkpoint count";
  // Slot 0 is never written nor read.
  for (let i = SLOT; i < da.length; i++) {
    if (!Object.is(da[i], db[i])) return `checkpoint value ${i}: ${da[i]} vs ${db[i]}`;
  }
  for (let j = 1; j < a.checkpoints.ids.length; j++) {
    if (a.checkpoints.ids[j] !== b.checkpoints.ids[j]) return `checkpoint id ${j}`;
  }
  if (JSON.stringify(a.rests) !== JSON.stringify(b.rests)) return "rest runs";
  return null;
}

describe("rebuildCameraPath", () => {
  it("equals a full rebuild after every edit of a random edit sequence", () => {
    for (let seed = 1; seed <= 60; seed++) {
      const r = rng(seed * 7919);
      const duration = 30 + r() * 150;
      const track = r() < 0.8 ? randomTrack(r, duration) : null;
      let segments = randomSegments(r, duration);
      let build: CameraBuild = buildCameraBuild(segments, track, duration);
      for (let step = 0; step < 25; step++) {
        // Some steps change several segments at once, far apart (undo of a batch, a
        // re-detection): the gap between two changes must not be taken for the tail.
        const edits = r() < 0.3 ? 2 + Math.floor(r() * 3) : 1;
        for (let e = 0; e < edits; e++) segments = randomEdit(r, segments, duration);
        build = rebuildCameraPath(build, segments, track, duration);
        const full = buildCameraBuild(segments, track, duration);
        expect(buildDifference(build, full), `seed ${seed}, edit ${step}`).toBeNull();
      }
    }
  });

  it("follows a live edge drag frame by frame without drifting", () => {
    const r = rng(42);
    const duration = 600;
    const track = randomTrack(r, duration);
    const segments = randomSegments(r, duration);
    const target = segments[Math.floor(segments.length / 2)];
    const limit = segments.find((s) => s.start > target.end)?.start ?? duration;
    let build = buildCameraBuild(segments, track, duration);
    let current = segments;
    for (let k = 1; k <= 30; k++) {
      const end = Math.min(limit, target.end + k * 0.37);
      current = current.map((s) => (s.id === target.id ? { ...target, end } : s));
      build = rebuildCameraPath(build, current, track, duration);
    }
    expect(firstDifference(build.path, buildCameraPath(current, track, duration))).toBeNull();
  });

  it("equals a full rebuild when edits make neighbours chain or stop chaining", () => {
    for (let seed = 1; seed <= 40; seed++) {
      const r = rng(seed * 104729);
      const duration = 80;
      const track = randomTrack(r, duration);
      // Back to back zooms with gaps around the 0.15 s chaining limit and short blocks.
      let segments: ZoomSegment[] = [];
      let t = 2;
      while (t < duration - 6) {
        const end = t + 1 + r() * 2.5;
        segments.push(randomSegment(r, t, end));
        t = end + [0, 0.05, 0.14, 0.16, 0.4][Math.floor(r() * 5)];
      }
      let build = buildCameraBuild(segments, track, duration);
      for (let step = 0; step < 30; step++) {
        const i = Math.floor(r() * segments.length);
        const s = segments[i];
        const nextStart = segments[i + 1]?.start ?? duration;
        const prevEnd = segments[i - 1]?.end ?? 0;
        const wiggle = [0, 0.1, 0.15, 0.2][Math.floor(r() * 4)];
        const edited =
          r() < 0.5
            ? {
                ...s,
                end: Math.max(
                  s.start + 1,
                  Math.min(nextStart - (r() < 0.5 ? 0 : wiggle), s.end + (r() - 0.5) * 2),
                ),
              }
            : {
                ...s,
                start: Math.min(
                  s.end - 1,
                  Math.max(prevEnd + (r() < 0.5 ? 0 : wiggle), s.start + (r() - 0.5) * 2),
                ),
              };
        segments = segments.map((x) => (x === s ? edited : x));
        build = rebuildCameraPath(build, segments, track, duration);
        const full = buildCameraBuild(segments, track, duration);
        expect(buildDifference(build, full), `seed ${seed}, edit ${step}`).toBeNull();
      }
    }
  });

  it("keeps the same path object when no segment object changed", () => {
    const segments = [randomSegment(rng(3), 2, 5)];
    const build = buildCameraBuild(segments, null, 10);
    expect(rebuildCameraPath(build, [...segments], null, 10).path).toBe(build.path);
  });

  it("rebuilds from scratch when the track or the duration changes", () => {
    const r = rng(5);
    const segments = randomSegments(r, 60);
    const a = randomTrack(r, 60);
    const b = randomTrack(r, 60);
    const build = buildCameraBuild(segments, a, 60);
    expect(
      firstDifference(
        rebuildCameraPath(build, segments, b, 60).path,
        buildCameraPath(segments, b, 60),
      ),
    ).toBeNull();
    expect(
      firstDifference(
        rebuildCameraPath(build, segments, a, 61).path,
        buildCameraPath(segments, a, 61),
      ),
    ).toBeNull();
  });

  it("re-simulates only the moved stretch when the end of a long block is dragged", () => {
    // 100% timeline zoom on a 54-minute take: 300 px is ~13 minutes, so a dragged block
    // grows to minutes. The rebuild must not re-simulate the whole block each frame.
    const r = rng(77);
    const duration = 54 * 60;
    const track = randomTrack(r, duration);
    const long = { ...randomSegment(r, 1500, 1512), mode: "follow" as const };
    let segments = [randomSegment(r, 100, 110), long, randomSegment(r, 2700, 2710)];
    let build = buildCameraBuild(segments, track, duration);
    for (let end = 1512; end <= 2290; end += 6.5) {
      segments = segments.map((s) => (s.id === long.id ? { ...long, end } : s));
      build = rebuildCameraPath(build, segments, track, duration);
    }
    expect(firstDifference(build.path, buildCameraPath(segments, track, duration))).toBeNull();
    const step = segments.map((s) => (s.id === long.id ? { ...long, end: 2296.5 } : s));
    const incremental = fastest(() => rebuildCameraPath(build, step, track, duration));
    const full = fastest(() => buildCameraBuild(step, track, duration));
    expect(incremental).toBeLessThan(full / 3);
  });

  it("re-simulates only around the edit on a long take", () => {
    // A 54-minute take with ~128 zooms (the owner's case). The edit is one zoom in the
    // middle, so the copied prefix and tail must cover most of the path.
    const r = rng(54);
    const duration = 54 * 60;
    const track = randomTrack(r, duration);
    const segments: ZoomSegment[] = [];
    for (let k = 0; k < 128; k++) {
      const start = 5 + k * 25 + r() * 5;
      segments.push(randomSegment(r, start, start + 3 + r() * 8));
    }
    const build = buildCameraBuild(segments, track, duration);
    const target = segments[64];
    const edited = segments.map((s) => (s === target ? { ...s, end: s.end + 2 } : s));
    const next = rebuildCameraPath(build, edited, track, duration);
    const incremental = fastest(() => rebuildCameraPath(build, edited, track, duration));
    const full = fastest(() => buildCameraBuild(edited, track, duration));
    expect(firstDifference(next.path, buildCameraPath(edited, track, duration))).toBeNull();
    // Generous: the point is "a fraction", not a benchmark (CI machines are noisy).
    expect(incremental).toBeLessThan(full / 3);
  });
});
