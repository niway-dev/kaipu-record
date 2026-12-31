import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parseCursorTrack, type CursorTrack } from "@shared/cursor-track";
import { detectZoomSegments } from "./detect-zoom-segments";
import { ZOOM_DEFAULTS } from "./zoom-model";

const MAX_COVERAGE = 0.6;
const MAX_DWELL_COVERAGE = 0.45;

function coverage(segments: { start: number; end: number }[], durationSeconds: number): number {
  return segments.reduce((sum, s) => sum + (s.end - s.start), 0) / durationSeconds;
}

describe("real screen recording without clicks", () => {
  const json = readFileSync(
    resolve(__dirname, "../../../../../shared/__fixtures__/real-screen-2026-09-22.cursor.json"),
    "utf8",
  );
  const track = parseCursorTrack(json)!;
  const duration = 25;

  it("proposes no zoom at the default sensitivity", () => {
    expect(detectZoomSegments(track, duration, ZOOM_DEFAULTS.sensitivity)).toEqual([]);
  });
  it("keeps dwell zooms within the coverage budget at maximum sensitivity", () => {
    const segs = detectZoomSegments(track, duration, 100);
    expect(coverage(segs, duration)).toBeLessThan(MAX_DWELL_COVERAGE);
  });
});

describe("click-heavy demo", () => {
  const duration = 90;
  const steps: [number, number, number][] = [
    [4, 0.12, 0.08],
    [7, 0.15, 0.2],
    [8, 0.16, 0.22],
    [13, 0.5, 0.5],
    [19, 0.88, 0.1],
    [22, 0.9, 0.12],
    [30, 0.3, 0.7],
    [34, 0.5, 0.72],
    [38, 0.7, 0.74],
    [47, 0.2, 0.3],
    [56, 0.8, 0.8],
    [63, 0.45, 0.45],
    [64, 0.46, 0.45],
    [72, 0.1, 0.9],
    [76, 0.92, 0.95],
    [80, 0.5, 0.5],
    [duration - 0.5, 0.97, 0.97],
  ];
  const track: CursorTrack = {
    version: 1,
    display: { id: "1", width: 1920, height: 1080, scaleFactor: 1 },
    anchor: "exact",
    clicksAvailable: true,
    t: [0, duration * 1000],
    x: [0.5, 0.5],
    y: [0.5, 0.5],
    clicks: steps.map(([s, x, y]) => ({ t: s * 1000, x, y, button: 0 })),
  };
  const segs = detectZoomSegments(track, duration, ZOOM_DEFAULTS.sensitivity);

  it("zooms stay within the coverage budget", () => {
    expect(coverage(segs, duration)).toBeLessThan(MAX_COVERAGE);
  });
  it("no zoom lands on the Stop button", () => {
    expect(segs.every((s) => s.end <= duration)).toBe(true);
    expect(segs.some((s) => s.anchor && s.anchor.x > 0.95)).toBe(false);
  });
  it("segments are ordered, apart and long enough", () => {
    segs.forEach((s, i) => {
      expect(s.end - s.start).toBeGreaterThanOrEqual(1);
      if (i > 0) expect(segs[i - 1].end).toBeLessThanOrEqual(s.start);
    });
  });
});
