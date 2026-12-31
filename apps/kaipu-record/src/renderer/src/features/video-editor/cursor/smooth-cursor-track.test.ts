import { describe, expect, it } from "vitest";
import { isOnDisplay, sampleCursor, type CursorTrack } from "@shared/cursor-track";
import { smoothCursorTrack } from "./smooth-cursor-track";
import { track } from "./cursor-test-fixtures";

const STEP_MS = 8;

function sweep(clicks: CursorTrack["clicks"], jitter = 0): CursorTrack {
  const t = Array.from({ length: 251 }, (_, i) => i * STEP_MS);
  const noise = (i: number, axis: number): number => jitter * Math.sin(i * 12.9898 + axis * 78.233);
  return {
    ...track,
    t,
    x: t.map((ms, i) => 0.2 + 0.6 * (ms / 2000) + noise(i, 0)),
    y: t.map((ms, i) => 0.5 + 0.2 * Math.sin(ms / 400) + noise(i, 1)),
    clicks,
  };
}

function rmsAcceleration(t: number[], v: number[]): number {
  let sum = 0;
  let count = 0;
  for (let i = 1; i < t.length - 1; i++) {
    const a = (v[i + 1] - 2 * v[i] + v[i - 1]) / ((t[i + 1] - t[i]) * (t[i] - t[i - 1]));
    sum += a * a;
    count++;
  }
  return Math.sqrt(sum / count);
}

describe("smoothCursorTrack", () => {
  it("passes through every click exactly, including clicks closer than the smoothing window", () => {
    const clicks = [
      { t: 700, x: 0.9, y: 0.1, button: 0 as const },
      { t: 790, x: 0.15, y: 0.85, button: 0 as const },
      { t: 1203, x: 0.5, y: 0.5, button: 0 as const },
    ];
    const smooth = smoothCursorTrack(sweep(clicks), 80);
    for (const c of clicks) {
      const p = sampleCursor(smooth, c.t)!;
      expect(p.x).toBeCloseTo(c.x, 9);
      expect(p.y).toBeCloseTo(c.y, 9);
    }
  });

  it("leaves the track untouched away from the clicks", () => {
    const click = { t: 1000, x: 0.9, y: 0.1, button: 0 as const };
    const pinned = smoothCursorTrack(sweep([click]), 50);
    const plain = smoothCursorTrack({ ...sweep([click]), clicksAvailable: false }, 50);
    for (const ms of [0, 200, 400, 1600, 2000]) {
      expect(sampleCursor(pinned, ms)!.x).toBeCloseTo(sampleCursor(plain, ms)!.x, 6);
      expect(sampleCursor(pinned, ms)!.y).toBeCloseTo(sampleCursor(plain, ms)!.y, 6);
    }
  });

  it("does not pin clicks the recorder could not capture", () => {
    const click = { t: 1000, x: 0.9, y: 0.1, button: 0 as const };
    const smooth = smoothCursorTrack({ ...sweep([click]), clicksAvailable: false }, 80);
    const p = sampleCursor(smooth, 1000)!;
    expect(Math.hypot(p.x - click.x, p.y - click.y)).toBeGreaterThan(0.1);
  });

  it("does not pin a click made while the pointer was on another display", () => {
    const raw = sweep([{ t: 1000, x: 0.5, y: 0.5, button: 0 }]);
    const away = { ...raw, x: raw.x.map((x, i) => (raw.t[i] >= 900 && raw.t[i] <= 1100 ? -2 : x)) };
    const smooth = smoothCursorTrack(away, 80);
    expect(isOnDisplay(sampleCursor(smooth, 1000)!)).toBe(false);
  });

  it("keeps every smoothed sample on the display", () => {
    const raw = sweep([{ t: 1000, x: 1, y: 0, button: 0 }]);
    const smooth = smoothCursorTrack(raw, 80);
    expect(smooth.x.every((x) => x >= 0 && x <= 1)).toBe(true);
    expect(smooth.y.every((y) => y >= 0 && y <= 1)).toBe(true);
  });

  it("never leaves the display when clicks sit within a few sigma of each other", () => {
    const clicks = [
      { t: 700, x: 0.9, y: 0.1, button: 0 as const },
      { t: 790, x: 0.15, y: 0.85, button: 0 as const },
      { t: 850, x: 0.9, y: 0.95, button: 0 as const },
    ];
    const smooth = smoothCursorTrack(sweep(clicks), 80);
    expect(smooth.x.every((x) => x >= 0 && x <= 1)).toBe(true);
    expect(smooth.y.every((y) => y >= 0 && y <= 1)).toBe(true);
    for (const c of clicks) {
      const p = sampleCursor(smooth, c.t)!;
      expect(p.x).toBeCloseTo(c.x, 9);
      expect(p.y).toBeCloseTo(c.y, 9);
    }
  });

  it("keeps the neighbours of a click at the display edge on the display", () => {
    const click = { t: 1000, x: 0.99, y: 0.01, button: 0 as const };
    const raw = sweep([click, { t: 1030, x: 0.6, y: 0.4, button: 0 }]);
    const smooth = smoothCursorTrack(raw, 80);
    expect(smooth.x.every((x) => x >= 0 && x <= 1)).toBe(true);
    expect(smooth.y.every((y) => y >= 0 && y <= 1)).toBe(true);
    const p = sampleCursor(smooth, 1000)!;
    expect(p.x).toBeCloseTo(0.99, 9);
    expect(p.y).toBeCloseTo(0.01, 9);
  });

  it("keeps samples that were off the display off the display next to a click", () => {
    const raw = sweep([
      { t: 800, x: 0.5, y: 0.5, button: 0 },
      { t: 1200, x: 0.5, y: 0.5, button: 0 },
    ]);
    const away = {
      ...raw,
      x: raw.x.map((x, i) => (raw.t[i] > 880 && raw.t[i] < 1120 ? -2 : x)),
    };
    const smooth = smoothCursorTrack(away, 80);
    const inside = smooth.t.map((ms, i) => (ms > 900 && ms < 1100 ? i : -1)).filter((i) => i >= 0);
    expect(inside.length).toBeGreaterThan(10);
    for (const i of inside) expect(isOnDisplay({ x: smooth.x[i], y: smooth.y[i] })).toBe(false);
  });

  it("returns the recorded positions when smoothing is off", () => {
    const raw = sweep([{ t: 1000, x: 0.9, y: 0.1, button: 0 }]);
    const smooth = smoothCursorTrack(raw, 0);
    for (const ms of [0, 333, 1000, 1999])
      expect(sampleCursor(smooth, ms)).toEqual(sampleCursor(raw, ms));
  });

  it("removes at least 70% of the acceleration of a jittery pointer", () => {
    const raw = sweep([], 0.002);
    const smooth = smoothCursorTrack(raw, 50);
    for (const axis of ["x", "y"] as const) {
      expect(rmsAcceleration(smooth.t, smooth[axis])).toBeLessThan(
        0.3 * rmsAcceleration(raw.t, raw[axis]),
      );
    }
  });
});
