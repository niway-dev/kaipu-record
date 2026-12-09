import { createElement } from "react";
import { render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildCameraPath } from "../zoom/camera-path";
import { CursorLayer, hitsCursor } from "./cursor-layer";
import { DEFAULT_CURSOR, type CursorFrame } from "./cursor-model";
import { track } from "./cursor-test-fixtures";

const arrow: CursorFrame = {
  x: 100,
  y: 100,
  size: 40,
  style: "arrow",
  bounce: 1,
  tilt: 0,
  click: null,
};

describe("clicking the drawn pointer", () => {
  it("hits the arrow's body and its padding, and misses beside it", () => {
    expect(hitsCursor(arrow, 110, 120, 4)).toBe(true); // inside the body
    expect(hitsCursor(arrow, 97, 98, 4)).toBe(true); // just above-left of the tip
    expect(hitsCursor(arrow, 100 + 40 * 0.65 + 10, 120, 4)).toBe(false); // right of it
    expect(hitsCursor(arrow, 110, 150, 4)).toBe(false); // below it
  });

  it("uses a circle for the dot and the spotlight", () => {
    const dot = { ...arrow, style: "dot" as const };
    expect(hitsCursor(dot, 100 + 40 * 0.22 + 3, 100, 4)).toBe(true);
    expect(hitsCursor(dot, 100 + 40 * 0.22 + 5, 100, 4)).toBe(false);
    const spotlight = { ...arrow, style: "spotlight" as const };
    expect(hitsCursor(spotlight, 100 + 40 * 0.22 + 3, 100, 4)).toBe(true);
    expect(hitsCursor(spotlight, 145, 100, 4)).toBe(false); // inside the glow, off-centre
  });
});

describe("CursorLayer over a still picture", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("redraws on display refreshes while playing, with no decoded frame", () => {
    const refresh: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => refresh.push(cb));
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    const clearRect = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
      clearRect,
    } as unknown as CanvasRenderingContext2D);
    const video = document.createElement("video");
    Object.defineProperty(video, "currentTime", { value: 0.2, writable: true });
    Object.defineProperty(video, "paused", { value: false });
    render(
      createElement(CursorLayer, {
        data: { track, settings: DEFAULT_CURSOR },
        videoRef: { current: video },
        path: buildCameraPath([], null, 5),
        cameraEnabled: false,
        hidden: true,
        frame: { width: 1920, height: 1080 },
        redactions: [],
      }),
    );
    video.dispatchEvent(new Event("play"));
    clearRect.mockClear();
    refresh.shift()!(0);
    expect(clearRect).toHaveBeenCalledTimes(1);
  });
});
