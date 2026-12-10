import { describe, expect, it } from "vitest";
import type { CursorTrack } from "@shared/cursor-track";
import {
  buildCameraPath,
  cameraAt,
  cameraVelocityAt,
  clampAnchor,
  cropRect,
  easeWarp,
  isCameraMovingAt,
  MOTION_BLUR,
  motionBlurSamples,
  springStep,
  type CameraPath,
} from "./camera-path";
import { MOTION_PROFILES, motionRamps, type ZoomSegment } from "./zoom-model";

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
      expect(cameraAt(path, fixed.end + 1 / FPS)).toEqual(IDENTITY);
      expect(cameraAt(path, fixed.end - 0.1).scale).toBeGreaterThan(1);
    });

    it("zooms out inside the block, over the preset's ramp", () => {
      const { rampOut } = motionRamps(fixed);
      expect(cameraAt(path, fixed.end - rampOut - 0.01).scale).toBeCloseTo(2, 3);
      expect(cameraAt(path, fixed.end - rampOut / 2).scale).toBeCloseTo(
        Math.exp(Math.log(2) * (1 - easeWarp(0.5, MOTION_PROFILES.smooth.outWarp))),
        2,
      );
    });
  });

  it("interpolates the scale in log space along the warped ramp", () => {
    const s = seg({ start: 0.99, end: 5, scale: 4, mode: "fixed", anchor: null, preset: "smooth" });
    const path = buildCameraPath([s], null, 8);
    const { rampIn } = motionRamps(s);
    expect(cameraAt(path, s.start + rampIn / 2).scale).toBeCloseTo(
      Math.exp(Math.log(4) * easeWarp(0.5, MOTION_PROFILES.smooth.inWarp)),
      2,
    );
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
    const dx = 0.875 - 0.5;
    const dy = 0.2 - 0.5;
    for (let i = 0; i < path.scale.length; i++) {
      const w = (path.cx[i] - 0.5) / dx;
      expect((path.cy[i] - 0.5) / dy, `step ${i}`).toBeCloseTo(w, 5);
    }
  });

  it("a zoom on an off-centre anchor starts and ends at the centre, and holds the anchor between", () => {
    const s = seg({ start: 1, end: 5, mode: "fixed", anchor: { x: 0.4, y: 0.4 } });
    const path = buildCameraPath([s], null, 8);
    expect(cameraAt(path, s.start)).toEqual(IDENTITY);
    const mid = cameraAt(path, 3);
    expect(mid.cx).toBeCloseTo(0.4, 5);
    expect(mid.cy).toBeCloseTo(0.4, 5);
    expect(cameraAt(path, s.end)).toEqual(IDENTITY);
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
    it("moves with a small pointer motion", () => {
      const tr = track({
        t: [0, 3000, 3100, 3200, 6000],
        x: [0.5, 0.5, 0.52, 0.5, 0.5],
        y: [0.5, 0.5, 0.5, 0.5, 0.5],
      });
      const path = buildCameraPath([seg({ start: 0, end: 6, preset: "smooth" })], tr, 6);
      const cx = cameraAt(path, 3.1).cx;
      expect(Math.abs(cx - 0.5)).toBeGreaterThan(1e-5);
      expect(cx).toBeGreaterThan(0.5);
    });

    it("tracks the pointer", () => {
      const tr = track({
        t: [0, 2000, 2100, 8000],
        x: [0.3, 0.3, 0.7, 0.7],
        y: [0.5, 0.5, 0.5, 0.5],
      });
      const path = buildCameraPath([seg({ start: 0, end: 8, preset: "smooth" })], tr, 8);
      expect(cameraAt(path, 6).cx).toBeCloseTo(0.7, 2);
    });

    it("follows the pointer during the zoom-in", () => {
      const tr = track({ t: [0, 9000], x: [0.3, 0.3], y: [0.5, 0.5] });
      const s = seg({ start: 1, end: 8, anchor: { x: 0.6, y: 0.5 }, preset: "smooth" });
      const path = buildCameraPath([s], tr, 9);
      const { rampIn } = motionRamps(s);
      expect(cameraAt(path, s.start + rampIn).cx).toBeLessThan(0.45);
    });

    it("uses the anchor, when the segment has one, as its first aim", () => {
      const tr = track({ t: [0, 9000], x: [0.9, 0.9], y: [0.5, 0.5] });
      const s = seg({ start: 1, end: 8, anchor: { x: 0.3, y: 0.5 }, preset: "smooth" });
      const path = buildCameraPath([s], tr, 9);
      const { rampIn } = motionRamps(s);
      const cx = cameraAt(path, s.start + 0.25 * rampIn).cx;
      expect(cx).toBeLessThan(0.49);
      expect(cx).toBeGreaterThan(0.3);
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
      for (let t = flee; t <= s.end; t += 0.05) expect(cameraAt(path, t).cx).toBeCloseTo(0.5, 5);
    });

    it("keeps settling during the zoom-out toward the target it had when the zoom-out began", () => {
      const s = seg({ start: 1, end: 8, preset: "smooth" });
      const { rampOut } = motionRamps(s);
      const rampOutStart = s.end - rampOut;
      const R = rampOutStart * 1000;
      const trackA = track({
        t: [0, R - 100, R - 99, 9000],
        x: [0.3, 0.3, 0.7, 0.7],
        y: [0.5, 0.5, 0.5, 0.5],
      });
      const trackB = track({
        t: [0, R - 100, R - 99, R + 50, R + 51, 9000],
        x: [0.3, 0.3, 0.7, 0.7, 0.1, 0.1],
        y: [0.5, 0.5, 0.5, 0.5, 0.5, 0.5],
      });
      const pathA = buildCameraPath([s], trackA, 9);
      const pathB = buildCameraPath([s], trackB, 9);
      const n = (p: CameraPath, t: number) => {
        const c = cameraAt(p, t);
        return (c.cx - 0.5) / (0.5 * (1 - 1 / c.scale));
      };

      for (let t = rampOutStart; t <= rampOutStart + 0.5 * rampOut; t += 0.05) {
        expect(cameraAt(pathA, t).cx).toBeCloseTo(cameraAt(pathB, t).cx, 6);
      }
      expect(n(pathA, rampOutStart + 0.4 * rampOut)).toBeGreaterThan(
        n(pathA, rampOutStart + 0.1 * rampOut) + 1e-3,
      );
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
        for (let t = a.start + motionRamps(a).rampIn + 1 / FPS; t <= b.end - 1; t += 1 / FPS) {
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

  it("simulates an hour with 128 zooms into one path step per frame, at rest at the end", () => {
    const segments: ZoomSegment[] = Array.from({ length: 128 }, (_, i) =>
      seg({ id: `z${i}`, start: 10 + i * 27, end: 14 + i * 27 + (i % 5) }),
    );
    const tr = track({
      t: Array.from({ length: 7200 }, (_, i) => i * 500),
      x: Array.from({ length: 7200 }, (_, i) => 0.2 + (0.6 * ((i * 37) % 100)) / 100),
      y: Array.from({ length: 7200 }, (_, i) => 0.2 + (0.6 * ((i * 53) % 100)) / 100),
    });
    const path = buildCameraPath(segments, tr, 3600);
    expect(path.scale.length).toBe(3600 * FPS + 1);
    expect(cameraAt(path, 12).scale).toBeGreaterThan(1);
    expect(cameraAt(path, 3600)).toEqual(IDENTITY);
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

  it("reports d(ln scale)/dt peaking before the middle of the ramp", () => {
    const v = cameraVelocityAt(path, s.start + rampIn / 2);
    expect(v.vx).toBeGreaterThan(0);
    expect(Math.abs(v.vy)).toBeLessThan(1e-6);
    const early = cameraVelocityAt(path, s.start + 0.4 * rampIn).vLogScale;
    expect(early).toBeGreaterThan(cameraVelocityAt(path, s.start + 0.5 * rampIn).vLogScale);
    expect(early).toBeGreaterThan(cameraVelocityAt(path, s.start + 0.25 * rampIn).vLogScale);
  });

  it("tells a moving camera from a still one", () => {
    expect(isCameraMovingAt(path, 0.5)).toBe(false);
    expect(isCameraMovingAt(path, 3.5)).toBe(false);
    expect(isCameraMovingAt(path, s.start + rampIn / 2)).toBe(true);
    expect(isCameraMovingAt(path, s.end - 0.2)).toBe(true);
  });
});

describe("motionBlurSamples", () => {
  const W = 1920;
  const H = 1080;
  const OUT_FPS = 60;
  const shutter = (MOTION_BLUR.shutterAngle / (360 * OUT_FPS)) * MOTION_BLUR.intensity;
  const STEPS = 180;
  const T = 1.5;

  function linearPath(rates: { vx?: number; vLogScale?: number }): CameraPath {
    const { vx = 0, vLogScale = 0 } = rates;
    const at = (f: (i: number) => number) => Float32Array.from({ length: STEPS }, (_, i) => f(i));
    return {
      fps: OUT_FPS,
      cx: at((i) => 0.25 + (vx * i) / OUT_FPS),
      cy: at(() => 0.5),
      scale: at((i) => Math.exp((vLogScale * i) / OUT_FPS)),
    };
  }
  const panning = (px: number) => linearPath({ vx: px / (W * shutter) });
  const zooming = (px: number) =>
    linearPath({ vLogScale: px / ((Math.hypot(W, H) / 2) * shutter) });
  const taps = (path: CameraPath) => motionBlurSamples(path, T, W, H, OUT_FPS).length;

  it("is the camera at t alone at rest, however long the path", () => {
    const s = seg({ start: 1, end: 6, scale: 4, mode: "fixed", anchor: { x: 0.8, y: 0.5 } });
    const path = buildCameraPath([s], null, 8);
    for (const t of [0.5, 3.5]) {
      expect(motionBlurSamples(path, t, W, H, OUT_FPS)).toEqual([cameraAt(path, t)]);
    }
  });

  it("stays a single sample just under the deadband and blurs just over it", () => {
    expect(taps(panning(MOTION_BLUR.deadbandPx * 0.95))).toBe(1);
    expect(taps(panning(MOTION_BLUR.deadbandPx * 1.05))).toBe(3);
  });

  it("takes more taps as the travel in the shutter grows", () => {
    expect(taps(panning(2))).toBe(3);
    expect(taps(panning(6))).toBe(5);
    expect(taps(panning(15))).toBe(7);
    expect(taps(panning(500))).toBe(7);
  });

  it("measures a pure zoom by the corner's travel", () => {
    expect(taps(zooming(MOTION_BLUR.deadbandPx * 0.95))).toBe(1);
    expect(taps(zooming(2))).toBe(3);
    expect(taps(zooming(15))).toBe(7);
  });

  it("spreads the taps evenly and symmetrically across the shutter", () => {
    const samples = motionBlurSamples(panning(15), T, W, H, OUT_FPS);
    const centre = cameraAt(panning(15), T);
    expect(samples[3]).toEqual(centre);
    const gaps = samples.slice(1).map((s, i) => s.cx - samples[i].cx);
    for (const gap of gaps) expect(gap).toBeCloseTo(gaps[0], 5);
    expect((samples[0].cx + samples[6].cx) / 2).toBeCloseTo(centre.cx, 5);
    expect((samples[6].cx - samples[0].cx) * W).toBeCloseTo(15, 1);
  });

  it("clamps the travel across the shutter so a jump never washes the frame out", () => {
    const samples = motionBlurSamples(panning(500), T, W, H, OUT_FPS);
    const span = samples[samples.length - 1].cx - samples[0].cx;
    expect(span * W).toBeCloseTo(MOTION_BLUR.maxPx, 1);
  });

  it("doubles the shutter window when the output rate halves", () => {
    const path = panning(6);
    const slower = motionBlurSamples(path, T, W, H, OUT_FPS / 2);
    const span = (s: ReturnType<typeof motionBlurSamples>) => s[s.length - 1].cx - s[0].cx;
    expect(span(slower)).toBeCloseTo(span(motionBlurSamples(path, T, W, H, OUT_FPS)) * 2, 4);
  });
});

describe("clampAnchor", () => {
  it("keeps a 2× window inside the frame", () => {
    expect(clampAnchor({ x: 0.9, y: 0.1 }, 2)).toEqual({ x: 0.75, y: 0.25 });
  });
});

describe("easeWarp", () => {
  function steepestX(k: number): number {
    let bestX = 0;
    let bestSlope = -Infinity;
    for (let i = 0; i < 1000; i++) {
      const x = i / 1000;
      const slope = (easeWarp(x + 0.001, k) - easeWarp(x, k)) * 1000;
      if (slope > bestSlope) {
        bestSlope = slope;
        bestX = x;
      }
    }
    return bestX;
  }

  it("returns 0 and 1 at the ends, clamping outside [0, 1]", () => {
    expect(easeWarp(0, 0.3)).toBe(0);
    expect(easeWarp(1, 0.3)).toBe(1);
    expect(easeWarp(-0.5, 0.3)).toBe(0);
    expect(easeWarp(1.5, 0.3)).toBe(1);
  });

  it("is strictly increasing on 100 evenly spaced points", () => {
    let prev = -Infinity;
    for (let i = 0; i < 100; i++) {
      const value = easeWarp(i / 99, 0.5);
      expect(value).toBeGreaterThan(prev);
      prev = value;
    }
  });

  it("equals the quintic ease when k is 0", () => {
    for (let i = 0; i <= 10; i++) {
      const x = i / 10;
      const expected = 6 * x ** 5 - 15 * x ** 4 + 10 * x ** 3;
      expect(easeWarp(x, 0)).toBeCloseTo(expected, 12);
    }
  });

  it("moves the steepest point earlier for k = 0.5", () => {
    const x = steepestX(0.5);
    expect(x, `steepest x for k = 0.5 was ${x}`).toBeGreaterThanOrEqual(0.32);
    expect(x, `steepest x for k = 0.5 was ${x}`).toBeLessThanOrEqual(0.38);
  });

  it("moves the steepest point earlier for k = 0.3", () => {
    const x = steepestX(0.3);
    expect(x, `steepest x for k = 0.3 was ${x}`).toBeGreaterThanOrEqual(0.37);
    expect(x, `steepest x for k = 0.3 was ${x}`).toBeLessThanOrEqual(0.43);
  });
});
