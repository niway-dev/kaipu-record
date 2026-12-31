import { describe, expect, it } from "vitest";
import { cappedSlideFps, createFrameRateCap } from "./frame-rate-cap";

/** Output frames per second after the cap, for `seconds` of a source at `fps`. */
function keptPerSecond(
  sourceFps: number,
  maxFps: number | null,
  seconds = 10,
  jitter: (i: number) => number = () => 0,
): number {
  const cap = createFrameRateCap(maxFps);
  let kept = 0;
  for (let i = 0; i < sourceFps * seconds; i++) {
    if (cap.keep(i / sourceFps + jitter(i))) kept++;
  }
  return kept / seconds;
}

describe("createFrameRateCap", () => {
  it("lands every common recording rate on 24 fps", () => {
    expect(keptPerSecond(48, 24)).toBeCloseTo(24, 0);
    expect(keptPerSecond(60, 24)).toBeCloseTo(24, 0);
    // The default recording quality is 30 fps: the old rule exported it at 15 fps.
    expect(keptPerSecond(30, 24)).toBeCloseTo(24, 0);
  });

  it("keeps every frame of a source at or below the cap, capture jitter included", () => {
    expect(keptPerSecond(24, 24)).toBe(24);
    // ±4 ms of jitter, alternating — frames a hair before their slot must survive.
    expect(keptPerSecond(24, 24, 10, (i) => (i % 2 ? -0.004 : 0.004))).toBe(24);
    expect(keptPerSecond(15, 24)).toBe(15);
  });

  it("never exceeds the cap in any one-second window", () => {
    const cap = createFrameRateCap(24);
    const kept: number[] = [];
    for (let i = 0; i < 600; i++) {
      const ts = i / 60 + (i % 3 === 0 ? 0.003 : 0);
      if (cap.keep(ts)) kept.push(ts);
    }
    for (let start = 0; start < 9; start += 0.25) {
      const inWindow = kept.filter((t) => t >= start && t < start + 1).length;
      expect(inWindow).toBeLessThanOrEqual(25); // a slot straddling each window edge
    }
  });

  it("keeps everything without a cap", () => {
    expect(keptPerSecond(60, null)).toBe(60);
  });

  it("drops a frame that rounds into a slot already taken (monotonic output)", () => {
    const cap = createFrameRateCap(24);
    expect(cap.keep(0)).toBe(true);
    expect(cap.keep(0.01)).toBe(false);
    expect(cap.keep(0.03)).toBe(true); // nearest slot is 1 (0.0417)
  });
});

describe("createFrameRateCap with a ramp rate", () => {
  const keptTimes = (
    sourceFps: number,
    seconds: number,
    isRamp: (t: number) => boolean,
    maxFps = 30,
    rampFps: number | null = 60,
  ): number[] => {
    const cap = createFrameRateCap(maxFps, rampFps);
    const kept: number[] = [];
    for (let i = 0; i < sourceFps * seconds; i++) {
      const t = i / sourceFps;
      if (cap.keep(t, isRamp(t))) kept.push(t);
    }
    return kept;
  };
  const gaps = (times: number[]): number[] => times.slice(1).map((t, i) => t - times[i]!);

  it("keeps a 30 fps recording whole and a 60 fps one at every other frame outside ramps", () => {
    expect(keptTimes(30, 4, () => false)).toHaveLength(120);
    const sixty = keptTimes(60, 4, () => false);
    expect(sixty).toHaveLength(120);
    for (const gap of gaps(sixty)) expect(gap).toBeCloseTo(1 / 30, 6);
  });

  it("keeps every frame of a 60 fps recording inside a ramp", () => {
    const kept = keptTimes(60, 4, () => true);
    expect(kept).toHaveLength(240);
    for (const gap of gaps(kept)) expect(gap).toBeCloseTo(1 / 60, 6);
  });

  it("emits even 60 fps intervals through a ramp and even 30 fps intervals around it", () => {
    const inRamp = (t: number) => t >= 1 && t < 2;
    const kept = keptTimes(60, 3, inRamp);
    const ramp = kept.filter(inRamp);
    expect(ramp).toHaveLength(60);
    for (const gap of gaps(ramp)) expect(gap).toBeCloseTo(1 / 60, 6);
    for (const gap of gaps(kept.filter((t) => t < 1))) expect(gap).toBeCloseTo(1 / 30, 6);
    for (const gap of gaps(kept.filter((t) => t >= 2))) expect(gap).toBeCloseTo(1 / 30, 6);
  });

  it("never keeps frames closer than a ramp slot when the rate changes", () => {
    const kept = keptTimes(120, 3, (t) => Math.floor(t * 4) % 2 === 0);
    for (const gap of gaps(kept)) expect(gap).toBeGreaterThanOrEqual(1 / 60 - 1e-9);
  });

  it("treats a ramp frame as an ordinary one without a ramp rate", () => {
    expect(keptTimes(60, 4, () => true, 30, null)).toHaveLength(120);
  });

  it("keeps everything without a cap, ramp or not", () => {
    const cap = createFrameRateCap(null, 60);
    expect([cap.keep(0, false), cap.keep(0.001, true)]).toEqual([true, true]);
  });
});

describe("cappedSlideFps", () => {
  it("synthesizes slides at the cap when it is lower", () => {
    expect(cappedSlideFps(30, 24)).toBe(24);
    expect(cappedSlideFps(30, null)).toBe(30);
    expect(cappedSlideFps(30, 60)).toBe(30);
  });
});
