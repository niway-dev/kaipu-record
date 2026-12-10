import { describe, expect, it } from "vitest";
import {
  isSoftZoom,
  MOTION_PROFILES,
  motionRamps,
  resolveMotionPreset,
  type ZoomSegment,
} from "./zoom-model";

const seg = (partial: Partial<ZoomSegment> = {}): ZoomSegment => ({
  id: "s",
  start: 0,
  end: 10,
  scale: 2,
  mode: "follow",
  anchor: null,
  smoothing: 70,
  origin: "auto",
  trigger: "click",
  ...partial,
});

describe("isSoftZoom", () => {
  it("flags windows shorter than SHARP_WINDOW_MIN_HEIGHT (690) source px", () => {
    expect(isSoftZoom(1080, 1.5)).toBe(false);
    expect(isSoftZoom(1080, 1.6)).toBe(true);
    expect(isSoftZoom(2160, 3)).toBe(false);
    expect(isSoftZoom(0, 4)).toBe(false); // unknown size: no hint
  });

  it("treats 1.51 as sharp and 1.53 as soft on the 1050 px display", () => {
    expect(isSoftZoom(1050, 1.51)).toBe(false);
    expect(isSoftZoom(1050, 1.53)).toBe(true);
  });
});

describe("resolveMotionPreset", () => {
  it("uses the explicit preset when there is one", () => {
    expect(resolveMotionPreset(seg({ preset: "cinematic", smoothing: 0 }))).toBe("cinematic");
  });
  it("maps the legacy smoothing slider deterministically when the preset is absent", () => {
    expect(resolveMotionPreset(seg({ smoothing: 0 }))).toBe("quick");
    expect(resolveMotionPreset(seg({ smoothing: 34.9 }))).toBe("quick");
    expect(resolveMotionPreset(seg({ smoothing: 35 }))).toBe("smooth");
    expect(resolveMotionPreset(seg({ smoothing: 70 }))).toBe("smooth");
    expect(resolveMotionPreset(seg({ smoothing: 75 }))).toBe("smooth");
    expect(resolveMotionPreset(seg({ smoothing: 75.1 }))).toBe("cinematic");
    expect(resolveMotionPreset(seg({ smoothing: 100 }))).toBe("cinematic");
  });
});

describe("motionRamps", () => {
  it("returns the preset's own ramps when the segment is long enough", () => {
    expect(motionRamps(seg({ preset: "smooth" }))).toEqual({ rampIn: 1.05, rampOut: 0.8 });
    expect(motionRamps(seg({ preset: "quick" }))).toEqual({ rampIn: 0.7, rampOut: 0.55 });
    expect(motionRamps(seg({ preset: "cinematic" }))).toEqual({ rampIn: 1.35, rampOut: 1.05 });
  });
  it("scales both ramps proportionally so a 15% plateau always remains", () => {
    const { rampIn, rampOut } = motionRamps(seg({ preset: "smooth", start: 0, end: 1 }));
    expect(rampIn + rampOut).toBeCloseTo(0.85, 12);
    expect(rampIn / rampOut).toBeCloseTo(
      MOTION_PROFILES.smooth.rampInSec / MOTION_PROFILES.smooth.rampOutSec,
      12,
    );
  });
  it("does not scale a segment whose ramps already leave 15% plateau", () => {
    const { rampIn, rampOut } = motionRamps(seg({ preset: "smooth", start: 0, end: 2.18 }));
    expect(rampIn).toBe(1.05);
    expect(rampOut).toBe(0.8);
  });
});
