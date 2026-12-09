import { describe, expect, it } from "vitest";
import { buildCameraPath } from "../zoom/camera-path";
import { motionRamps, type ZoomSegment } from "../zoom/zoom-model";
import { DEFAULT_CURSOR, overlayLayerData } from "../cursor/cursor-model";
import { track } from "../cursor/cursor-test-fixtures";
import { motionLiveOf } from "./export-motion";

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
