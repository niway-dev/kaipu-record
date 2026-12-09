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

describe("useCameraPreview layer promotion", () => {
  afterEach(() => vi.unstubAllGlobals());

  function mount(path: ReturnType<typeof buildCameraPath>, enabled: boolean, at: number) {
    vi.stubGlobal("requestAnimationFrame", vi.fn());
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    const video = document.createElement("video");
    Object.defineProperty(video, "currentTime", { value: at, writable: true });
    Object.defineProperty(video, "paused", { value: true });
    const content = document.createElement("div");
    renderHook(() => useCameraPreview({ current: video }, { current: content }, path, enabled));
    video.dispatchEvent(new Event("seeked"));
    return content;
  }

  it("keeps a transform through the near-identity start of a zoom instead of clearing it", () => {
    const path = buildCameraPath([zoom], null, 5);
    const justBefore = zoom.start + 1 / path.fps;
    expect(cameraAt(path, justBefore).scale).toBeLessThan(1.001);
    const content = mount(path, true, justBefore);
    expect(content.style.transform).toBe(cameraTransform(cameraAt(path, justBefore)));
    expect(content.style.willChange).toBe("transform");
  });

  it("leaves a scene without zooms and a disabled camera with no transform and no hint", () => {
    const content = mount(buildCameraPath([], null, 5), true, 1);
    expect(content.style.transform).toBe("");
    expect(content.style.willChange).toBe("");
    const off = mount(buildCameraPath([zoom], null, 5), false, 2);
    expect(off.style.transform).toBe("");
    expect(off.style.willChange).toBe("");
  });
});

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
