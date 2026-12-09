import { afterEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import { buildCameraPath, cameraAt } from "./camera-path";
import { cameraTransform } from "./camera-css";
import { motionRamps, type ZoomSegment } from "./zoom-model";
import { useCameraPreview } from "./use-camera-preview";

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

describe("useCameraPreview over a still picture", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("moves the camera on display refreshes while playing, with no decoded frame", () => {
    const refresh: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => refresh.push(cb));
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    const video = document.createElement("video");
    Object.defineProperty(video, "currentTime", { value: 0, writable: true });
    Object.defineProperty(video, "paused", { value: false });
    const content = document.createElement("div");
    const path = buildCameraPath([zoom], null, 5);
    renderHook(() => useCameraPreview({ current: video }, { current: content }, path, true));
    const midRamp = zoom.start + motionRamps(zoom).rampIn / 2;
    video.currentTime = midRamp;
    video.dispatchEvent(new Event("play"));
    refresh.shift()!(0);
    expect(content.style.transform).toBe(cameraTransform(cameraAt(path, midRamp)));
    expect(content.style.transform).not.toBe("");
  });
});
