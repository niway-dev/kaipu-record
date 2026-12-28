import { describe, expect, it } from "vitest";
import { buildCameraPath } from "../zoom/camera-path";
import { motionRamps, type ZoomSegment } from "../zoom/zoom-model";
import { DEFAULT_CURSOR, overlayLayerData } from "../cursor/cursor-model";
import { track } from "../cursor/cursor-test-fixtures";
import { ANIMATION_FPS, exportRatesOf, motionBlurOptionOf, motionLiveOf } from "./export-motion";

const zoom: ZoomSegment = {
  id: "z",
  start: 1,
  end: 3,
  scale: 2,
  mode: "fixed",
  anchor: { x: 0.7, y: 0.4 },
  smoothing: 70,
  origin: "auto",
  trigger: "click",
};
const { rampIn } = motionRamps(zoom);
const camera = buildCameraPath([zoom], null, 5);

describe("motionLiveOf", () => {
  it("is absent when the plan has neither a camera nor a cursor", () => {
    expect(motionLiveOf(null, null)).toBeUndefined();
  });

  it("follows the camera", () => {
    const live = motionLiveOf(camera, null)!;
    expect(live(0.5)).toBe(false);
    expect(live(zoom.start + rampIn / 2)).toBe(true);
    expect(live(2)).toBe(false);
  });

  it("follows the cursor", () => {
    const cursor = overlayLayerData(track, { ...DEFAULT_CURSOR, smoothing: 0 });
    const live = motionLiveOf(null, cursor)!;
    expect(live(0.25)).toBe(true);
    expect(live(2.5)).toBe(false);
  });

  it("is live when either source is", () => {
    const cursor = overlayLayerData(track, { ...DEFAULT_CURSOR, smoothing: 0 });
    const live = motionLiveOf(camera, cursor)!;
    expect(live(0.25)).toBe(true);
    expect(live(zoom.start + rampIn / 2)).toBe(true);
    expect(live(2)).toBe(false);
  });
});

describe("exportRatesOf", () => {
  const tier = { maxFps: 30, rampFps: 60 };

  it("fills animations at the ramp rate and reserves packets for it", () => {
    expect(exportRatesOf(tier, { motion: true })).toEqual({ fillFps: 60, packetCapFps: 60 });
  });

  it("holds both to the cap when the encoder cannot take the ramp rate", () => {
    expect(exportRatesOf({ ...tier, rampFps: null }, { motion: true })).toEqual({
      fillFps: 30,
      packetCapFps: 30,
    });
  });

  it("keeps webcam and floating fills at the cap without motion", () => {
    expect(exportRatesOf(tier, { motion: false })).toEqual({ fillFps: 30, packetCapFps: 30 });
    expect(exportRatesOf({ maxFps: 24, rampFps: null }, { motion: false }).fillFps).toBe(24);
  });

  it("fills an uncapped export at the animation rate", () => {
    const uncapped = { maxFps: null, rampFps: null };
    expect(exportRatesOf(uncapped, { motion: true })).toEqual({
      fillFps: ANIMATION_FPS,
      packetCapFps: null,
    });
    expect(exportRatesOf(uncapped, { motion: false }).packetCapFps).toBeNull();
  });
});

describe("motionBlurOptionOf", () => {
  it("shutters at the fill rate when the plan has motion blur on", () => {
    expect(motionBlurOptionOf(true, 60)).toEqual({ fps: 60 });
    expect(motionBlurOptionOf(true, 30)).toEqual({ fps: 30 });
  });

  it("is null when the plan has it off or absent", () => {
    expect(motionBlurOptionOf(false, 60)).toBeNull();
    expect(motionBlurOptionOf(undefined, 60)).toBeNull();
  });
});
