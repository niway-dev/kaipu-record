import { afterEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { buildCameraPath, cameraAt } from "./camera-path";
import { smoothCursorTrack } from "../cursor/smooth-cursor-track";
import { track as fixtureTrack } from "../cursor/cursor-test-fixtures";
import { useCameraPath } from "./use-camera-path";
import type { ZoomSegment } from "./zoom-model";

const seg = (scale: number): ZoomSegment => ({
  id: "z",
  start: 0,
  end: 4,
  scale,
  mode: "fixed",
  anchor: { x: 0.5, y: 0.5 },
  smoothing: 0,
  origin: "manual",
  trigger: null,
});

/** requestAnimationFrame under our control, so "one rebuild per frame" is observable. */
function manualFrames() {
  const queue: FrameRequestCallback[] = [];
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => queue.push(cb));
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  return {
    pending: () => queue.length,
    flush: () => {
      for (const cb of queue.splice(0)) cb(0);
    },
  };
}

afterEach(() => vi.unstubAllGlobals());

describe("useCameraPath", () => {
  it("builds synchronously on mount", () => {
    manualFrames();
    const { result } = renderHook(() => useCameraPath([seg(2)], null, 4, 0));
    expect(cameraAt(result.current, 3).scale).toBeGreaterThan(1);
  });

  it("coalesces a burst of live updates into one rebuild of the last inputs", () => {
    const frames = manualFrames();
    const { result, rerender } = renderHook(({ segments }) => useCameraPath(segments, null, 4, 0), {
      initialProps: { segments: [] as ZoomSegment[] },
    });
    const first = result.current;

    // Three pointermove ticks inside one frame — the hook must schedule exactly once.
    rerender({ segments: [seg(1.5)] });
    rerender({ segments: [seg(2)] });
    rerender({ segments: [seg(3)] });
    expect(frames.pending()).toBe(1);
    expect(result.current).toBe(first); // still the previous path, not yet rebuilt

    act(() => frames.flush());
    expect(result.current).not.toBe(first);
    // The LAST inputs won; the intermediate scales were skipped, not queued.
    expect(cameraAt(result.current, 3).scale).toBeCloseTo(3, 5);
    expect(frames.pending()).toBe(0);
  });

  it("follows the smoothed pointer, not the recorded one", () => {
    manualFrames();
    const t = Array.from({ length: 41 }, (_, i) => i * 100);
    const jittery = {
      ...fixtureTrack,
      t,
      x: t.map((_, i) => (i % 2 === 0 ? 0.3 : 0.7)),
      y: t.map(() => 0.5),
      clicks: [],
    };
    const follow: ZoomSegment = { ...seg(3), mode: "follow", anchor: null, end: 4 };
    const smoothing = 50;
    const { result } = renderHook(() => useCameraPath([follow], jittery, 4, smoothing));
    const smoothed = buildCameraPath([follow], smoothCursorTrack(jittery, smoothing), 4);
    expect(result.current).toEqual(smoothed);
    expect(result.current).not.toEqual(buildCameraPath([follow], jittery, 4));
  });
});
