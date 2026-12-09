import { describe, expect, it } from "vitest";
import type { CursorTrack } from "@shared/cursor-track";
import {
  buildCameraPath,
  cameraAt,
  cameraVelocityAt,
  clampAnchor,
  cropRect,
  isCameraMovingAt,
  springStep,
} from "./camera-path";
import { motionRamps, type ZoomSegment } from "./zoom-model";

const DISPLAY = { id: "1", width: 1600, height: 1000, scaleFactor: 2 };

function track(partial: Partial<CursorTrack> = {}): CursorTrack {
  return {
    version: 1,
    display: DISPLAY,
    anchor: "exact",
    clicksAvailable: true,
    t: [],
    x: [],
    y: [],
    clicks: [],
    ...partial,
  };
}

function seg(partial: Partial<ZoomSegment>): ZoomSegment {
  return {
    id: "s",
    start: 0,
    end: 1,
    scale: 2,
    mode: "follow",
    anchor: null,
    smoothing: 70,
    origin: "auto",
    trigger: "click",
    ...partial,
  };
}

const FPS = 60;
const IDENTITY = { cx: 0.5, cy: 0.5, scale: 1 };

/** Every step of the path as a camera state. */
function steps(path: ReturnType<typeof buildCameraPath>) {
  return Array.from(path.scale, (scale, i) => ({ cx: path.cx[i], cy: path.cy[i], scale }));
}

function expectInsideFrame(cam: { cx: number; cy: number; scale: number }, label = ""): void {
  const r = cropRect(cam);
  expect(r.x, label).toBeGreaterThanOrEqual(-1e-6);
  expect(r.y, label).toBeGreaterThanOrEqual(-1e-6);
  expect(r.x + r.w, label).toBeLessThanOrEqual(1 + 1e-6);
  expect(r.y + r.h, label).toBeLessThanOrEqual(1 + 1e-6);
}

describe("springStep", () => {
  it("converges to the goal without overshoot from rest", () => {
    let x = 0;
    let v = 0;
    for (let i = 0; i < 600; i++) {
      [x, v] = springStep(x, v, 1, 8, 1 / 60);
      expect(x).toBeLessThanOrEqual(1 + 1e-9);
    }
    expect(x).toBeCloseTo(1, 6);
  });
});

describe("buildCameraPath", () => {
  it("is identity with no segments", () => {
    const path = buildCameraPath([], null, 2);
    expect(path.scale.length).toBe(121);
    expect(cameraAt(path, 1)).toEqual(IDENTITY);
  });

  describe("timeline honesty", () => {
    const fixed = seg({
      start: 1,
      end: 5,
      mode: "fixed",
      anchor: { x: 0.7, y: 0.6 },
      preset: "smooth",
    });
    const path = buildCameraPath([fixed], null, 8);

    it("is at exact rest on both edges of the block", () => {
      expect(cameraAt(path, fixed.start)).toEqual(IDENTITY);
      expect(cameraAt(path, fixed.end)).toEqual(IDENTITY);
    });

    it("does not move before the block opens (no lookahead)", () => {
      expect(cameraAt(path, fixed.start - 0.2)).toEqual(IDENTITY);
      expect(cameraAt(path, fixed.start - 1 / FPS)).toEqual(IDENTITY);
      expect(cameraAt(path, fixed.start + 0.1).scale).toBeGreaterThan(1);
    });

    it("holds full magnification on the anchor through the plateau", () => {
      const mid = cameraAt(path, 3);
      expect(mid.scale).toBeCloseTo(2, 5);
      expect(mid.cx).toBeCloseTo(0.7, 5);
      expect(mid.cy).toBeCloseTo(0.6, 5);
    });

    it("has no asymptotic tail: the block's own ramp-out finishes the zoom", () => {
      // The critically damped spring needed 1.13 s past `end` to reach 99%.
      expect(cameraAt(path, fixed.end + 1 / FPS)).toEqual(IDENTITY);
      expect(cameraAt(path, fixed.end - 0.1).scale).toBeGreaterThan(1);
    });

    it("zooms out inside the block, over the preset's ramp", () => {
      const { rampOut } = motionRamps(fixed);
      expect(cameraAt(path, fixed.end - rampOut - 0.01).scale).toBeCloseTo(2, 3);
      expect(cameraAt(path, fixed.end - rampOut / 2).scale).toBeCloseTo(Math.SQRT2, 2);
    });
  });

  it("interpolates the scale in log space: a 4x zoom is 2x halfway", () => {
    // Opens at 0.99 s so that halfway up the 0.62 s ramp is the whole frame step 78.
    const s = seg({ start: 0.99, end: 5, scale: 4, mode: "fixed", anchor: null, preset: "smooth" });
    const path = buildCameraPath([s], null, 8);
    expect(path.scale[78]).toBeCloseTo(2, 5);
    // The arithmetic mean would be 2.5.
    expect(path.scale[78]).toBeLessThan(2.1);
  });

  it("gives a very short zoom a full plateau instead of aborting the ramp", () => {
    const s = seg({
      start: 1,
      end: 2,
      mode: "fixed",
      anchor: { x: 0.6, y: 0.5 },
      preset: "smooth",
    });
    const path = buildCameraPath([s], null, 4);
    expect(cameraAt(path, 1.5).scale).toBeCloseTo(2, 5);
    expect(cameraAt(path, 2)).toEqual(IDENTITY);
  });

  describe("zoom-out of a corner anchor (the 450 ms clamp kink)", () => {
    const s = seg({
      start: 1,
      end: 6,
      mode: "fixed",
      anchor: { x: 0.4, y: 0.4 },
      preset: "smooth",
    });
    const path = buildCameraPath([s], null, 8);
    const { rampOut } = motionRamps(s);
    const out0 = Math.round((s.end - rampOut) * FPS);
    const out1 = Math.round(s.end * FPS);

    it("starts leaving the anchor the moment the ramp-out begins, never frozen", () => {
      expect(path.cx[out0 - 2]).toBeCloseTo(0.4, 6);
      let previous = path.cx[out0];
      for (let i = out0 + 3; i <= out1; i += 3) {
        expect(path.cx[i], `step ${i}`).toBeGreaterThan(previous);
        previous = path.cx[i];
      }
      expect(path.cx[out1]).toBe(0.5);
    });

    it("has a bounded, continuous acceleration across the whole ramp", () => {
      const accel: number[] = [];
      for (let i = out0 - 6; i <= out1 + 6; i++) {
        accel.push((path.cx[i + 1] - 2 * path.cx[i] + path.cx[i - 1]) * FPS * FPS);
      }
      expect(Math.max(...accel.map(Math.abs))).toBeLessThan(3);
      // No step in acceleration (a velocity kink would show as a spike between neighbours).
      for (let i = 1; i < accel.length; i++) {
        expect(Math.abs(accel[i] - accel[i - 1]), `step ${i}`).toBeLessThan(0.35);
      }
    });
  });

  it("never lets the window leave the frame, for any anchor and scale", () => {
    const edges = [0, 0.02, 0.25, 0.5, 0.75, 0.98, 1];
    for (const x of edges) {
      for (const y of edges) {
        for (const scale of [1, 1.3, 2, 3, 4]) {
          const path = buildCameraPath(
            [seg({ start: 0.5, end: 4, mode: "fixed", anchor: { x, y }, scale, preset: "quick" })],
            null,
            5,
          );
          for (const cam of steps(path)) expectInsideFrame(cam, `${x},${y} x${scale}`);
        }
      }
    }
  });

  it("keeps the focus on a straight line while zooming (anchor-invariant)", () => {
    const s = seg({ start: 1, end: 5, scale: 4, mode: "fixed", anchor: { x: 0.9, y: 0.2 } });
    const path = buildCameraPath([s], null, 8);
    // The centre's offset from 0.5, over its full-zoom offset, is the same ratio on both axes.
    const dx = 0.875 - 0.5;
    const dy = 0.2 - 0.5;
    for (let i = 0; i < path.scale.length; i++) {
      const w = (path.cx[i] - 0.5) / dx;
      expect((path.cy[i] - 0.5) / dy, `step ${i}`).toBeCloseTo(w, 5);
    }
  });

  it("a zoom whose anchor is 0.4 ends exactly where it began, at the centre", () => {
    const s = seg({ start: 1, end: 5, mode: "fixed", anchor: { x: 0.4, y: 0.4 } });
    const path = buildCameraPath([s], null, 8);
    expect(cameraAt(path, 5.5)).toEqual(IDENTITY);
  });

  it("a fixed segment with a null anchor holds the frame centre instead of following", () => {
    const tr = track({ t: [0, 6000], x: [0.9, 0.9], y: [0.9, 0.9] });
    const path = buildCameraPath([seg({ start: 0, end: 6, mode: "fixed", anchor: null })], tr, 6);
    const mid = cameraAt(path, 3);
    expect(mid.scale).toBeCloseTo(2, 5);
    expect(mid.cx).toBeCloseTo(0.5, 5);
    expect(mid.cy).toBeCloseTo(0.5, 5);
  });

  it("a follow segment without a cursor track zooms on the frame centre", () => {
    const path = buildCameraPath([seg({ start: 0, end: 4 })], null, 4);
    const mid = cameraAt(path, 2);
    expect(mid.scale).toBeCloseTo(2, 5);
    expect(mid.cx).toBeCloseTo(0.5, 5);
    expect(mid.cy).toBeCloseTo(0.5, 5);
  });

  describe("follow mode", () => {
    it("ignores pointer motion inside the deadzone", () => {
      const tr = track({
        t: [0, 3000, 3100, 3200, 6000],
        x: [0.5, 0.5, 0.52, 0.5, 0.5],
        y: [0.5, 0.5, 0.5, 0.5, 0.5],
      });
      const path = buildCameraPath([seg({ start: 0, end: 6, preset: "smooth" })], tr, 6);
      expect(cameraAt(path, 3.1).cx).toBeCloseTo(0.5, 3);
    });

    it("tracks the pointer when it leaves the deadzone", () => {
      const tr = track({
        t: [0, 2000, 2100, 8000],
        x: [0.3, 0.3, 0.7, 0.7],
        y: [0.5, 0.5, 0.5, 0.5],
      });
      const path = buildCameraPath([seg({ start: 0, end: 8, preset: "smooth" })], tr, 8);
      // Target = pointer - deadzone (0.58 of the 0.25 half-window) = 0.7 - 0.145.
      expect(cameraAt(path, 6).cx).toBeCloseTo(0.555, 2);
    });

    it("aims once at the cursor where the zoom-in is going, and never turns back during it", () => {
      // The pointer is mid-flight from the right edge to the button on the left when the
      // block opens; the camera must head to one place, not follow the pointer's wake.
      const tr = track({
        t: [0, 1000, 2000, 3000, 9000],
        x: [0.9, 0.9, 0.2, 0.2, 0.2],
        y: [0.5, 0.5, 0.5, 0.5, 0.5],
      });
      const s = seg({ start: 1, end: 8, preset: "smooth" });
      const path = buildCameraPath([s], tr, 9);
      const { rampIn } = motionRamps(s);
      const i0 = Math.round(s.start * FPS);
      const i1 = Math.round((s.start + rampIn) * FPS);
      let direction = 0;
      for (let i = i0 + 1; i <= i1; i++) {
        const d = path.cx[i] - path.cx[i - 1];
        if (Math.abs(d) < 1e-7) continue;
        if (direction === 0) direction = Math.sign(d);
        expect(Math.sign(d), `step ${i}`).toBe(direction);
      }
      expect(direction).not.toBe(0);
    });

    it("uses the anchor, when the segment has one, as its first aim", () => {
      const tr = track({ t: [0, 9000], x: [0.9, 0.9], y: [0.5, 0.5] });
      const s = seg({ start: 1, end: 8, anchor: { x: 0.3, y: 0.5 }, preset: "smooth" });
      const path = buildCameraPath([s], tr, 9);
      const { rampIn } = motionRamps(s);
      expect(cameraAt(path, s.start + rampIn).cx).toBeCloseTo(0.3, 3);
    });

    it("freezes the focus while zooming out instead of chasing a fleeing pointer", () => {
      const s = seg({ start: 1, end: 8, preset: "smooth" });
      const { rampOut } = motionRamps(s);
      const flee = s.end - rampOut;
      const tr = track({
        t: [0, flee * 1000, (flee + 0.1) * 1000, 9000],
        x: [0.5, 0.5, 0.95, 0.95],
        y: [0.5, 0.5, 0.5, 0.5],
      });
      const path = buildCameraPath([s], tr, 9);
      // The window's centre during the ramp-out is w * (0.5 - 0.5): the focus stays at 0.5.
      for (let t = flee; t <= s.end; t += 0.05) expect(cameraAt(path, t).cx).toBeCloseTo(0.5, 5);
    });

    it("ignores a pointer that leaves the display instead of pulling toward the edge", () => {
      const tr = track({
        t: [0, 2000, 2001, 9000],
        x: [0.5, 0.5, 1.4, 1.4],
        y: [0.5, 0.5, 0.5, 0.5],
      });
      const path = buildCameraPath([seg({ start: 0, end: 9, preset: "smooth" })], tr, 9);
      for (const cam of steps(path)) expect(cam.cx).toBeCloseTo(0.5, 5);
    });
  });

  describe("chained segments", () => {
    const a = seg({
      id: "a",
      start: 1,
      end: 5,
      scale: 2,
      mode: "fixed",
      anchor: { x: 0.3, y: 0.3 },
    });
    const touching = seg({
      id: "b",
      start: 5,
      end: 9,
      scale: 3,
      mode: "fixed",
      anchor: { x: 0.8, y: 0.7 },
    });

    it("hands off directly from one zoom to the next instead of bouncing through 1x", () => {
      for (const gap of [0, 0.1, 0.15]) {
        const b = { ...touching, start: a.end + gap, end: a.end + gap + 4 };
        const path = buildCameraPath([a, b], null, 12);
        let minScale = Infinity;
        for (let t = a.start + 1; t <= b.end - 1; t += 1 / FPS) {
          minScale = Math.min(minScale, cameraAt(path, t).scale);
        }
        expect(minScale, `gap ${gap}`).toBeGreaterThanOrEqual(2 - 1e-5);
        expect(cameraAt(path, b.start + 2).scale).toBeCloseTo(3, 5);
        expect(cameraAt(path, b.start + 2).cx).toBeCloseTo(0.8, 5);
      }
    });

    it("returns to rest between zooms that are further apart", () => {
      const b = { ...touching, start: a.end + 0.5, end: a.end + 4.5 };
      const path = buildCameraPath([a, b], null, 12);
      expect(cameraAt(path, a.end)).toEqual(IDENTITY);
      expect(cameraAt(path, b.start)).toEqual(IDENTITY);
    });

    it("never leaves the frame while handing off between corners", () => {
      const b = { ...touching, start: a.end, scale: 4, anchor: { x: 1, y: 1 } };
      const c = { ...a, id: "c", start: 9, end: 12, scale: 4, anchor: { x: 0, y: 0 } };
      const path = buildCameraPath([a, b, c], null, 14);
      for (const cam of steps(path)) expectInsideFrame(cam);
    });
  });

  it("stays inside the frame and ends at rest for random zooms and pointers", () => {
    for (let seed = 1; seed <= 25; seed++) {
      let state = seed * 2654435761;
      const rnd = (): number => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        return state / 4294967296;
      };
      const tr = track({
        t: Array.from({ length: 80 }, (_, i) => i * 250),
        x: Array.from({ length: 80 }, () => rnd() * 1.3 - 0.15),
        y: Array.from({ length: 80 }, () => rnd() * 1.3 - 0.15),
      });
      const segments: ZoomSegment[] = [];
      let t = rnd() * 2;
      while (t < 17) {
        const end = Math.min(19.5, t + 1 + rnd() * 4);
        segments.push(
          seg({
            id: `z${segments.length}`,
            start: t,
            end,
            scale: 1 + rnd() * 3.5,
            mode: rnd() < 0.3 ? "fixed" : "follow",
            anchor: rnd() < 0.5 ? { x: rnd(), y: rnd() } : null,
            smoothing: Math.round(rnd() * 100),
          }),
        );
        t = end + (rnd() < 0.4 ? rnd() * 0.15 : rnd() * 2);
      }
      const path = buildCameraPath(segments, tr, 20);
      for (const cam of steps(path)) expectInsideFrame(cam, `seed ${seed}`);
      expect(cameraAt(path, 20)).toEqual(IDENTITY);
    }
  });

  it("simulates an hour with 128 zooms in under 30 ms", () => {
    const segments: ZoomSegment[] = Array.from({ length: 128 }, (_, i) =>
      seg({ id: `z${i}`, start: 10 + i * 27, end: 14 + i * 27 + (i % 5) }),
    );
    const tr = track({
      t: Array.from({ length: 7200 }, (_, i) => i * 500),
      x: Array.from({ length: 7200 }, (_, i) => 0.2 + (0.6 * ((i * 37) % 100)) / 100),
      y: Array.from({ length: 7200 }, (_, i) => 0.2 + (0.6 * ((i * 53) % 100)) / 100),
    });
    // Best of many: one run can land on a JIT tier-up or a busy CI core.
    let best = Infinity;
    for (let k = 0; k < 12; k++) {
      const t0 = performance.now();
      buildCameraPath(segments, tr, 3600);
      best = Math.min(best, performance.now() - t0);
    }
    expect(best).toBeLessThan(30);
  });

  it("is deterministic", () => {
    const s = [seg({ start: 1, end: 3 })];
    const tr = track({ t: [0, 3000], x: [0.2, 0.8], y: [0.2, 0.8] });
    expect(buildCameraPath(s, tr, 4)).toEqual(buildCameraPath(s, tr, 4));
  });
});

describe("camera velocity", () => {
  const s = seg({
    start: 1,
    end: 6,
    scale: 4,
    mode: "fixed",
    anchor: { x: 0.8, y: 0.5 },
    preset: "smooth",
  });
  const path = buildCameraPath([s], null, 8);
  const { rampIn } = motionRamps(s);

  it("is zero at rest and on the plateau", () => {
    expect(cameraVelocityAt(path, 0.5)).toEqual({ vx: 0, vy: 0, vLogScale: 0 });
    const plateau = cameraVelocityAt(path, 3.5);
    expect(Math.abs(plateau.vx)).toBeLessThan(1e-6);
    expect(Math.abs(plateau.vLogScale)).toBeLessThan(1e-6);
  });

  it("reports d(ln scale)/dt: the quintic's peak rate halfway up the ramp", () => {
    const v = cameraVelocityAt(path, s.start + rampIn / 2);
    // d/dt (u ln S) at u = 0.5 is ln 4 * E'(0.5) / rampIn, with E'(0.5) = 1.875.
    expect(v.vLogScale).toBeCloseTo((Math.log(4) * 1.875) / rampIn, 1);
    expect(v.vx).toBeGreaterThan(0);
    expect(Math.abs(v.vy)).toBeLessThan(1e-6);
  });

  it("tells a moving camera from a still one", () => {
    expect(isCameraMovingAt(path, 0.5)).toBe(false);
    expect(isCameraMovingAt(path, 3.5)).toBe(false);
    expect(isCameraMovingAt(path, s.start + rampIn / 2)).toBe(true);
    expect(isCameraMovingAt(path, s.end - 0.2)).toBe(true);
  });
});

describe("clampAnchor", () => {
  it("keeps a 2× window inside the frame", () => {
    expect(clampAnchor({ x: 0.9, y: 0.1 }, 2)).toEqual({ x: 0.75, y: 0.25 });
  });
});
