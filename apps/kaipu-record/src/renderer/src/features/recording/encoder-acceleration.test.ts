import { beforeEach, describe, expect, it, vi } from "vitest";

const canEncodeVideo = vi.hoisted(() => vi.fn());
vi.mock("mediabunny", () => ({ canEncodeVideo }));

import { recordingAcceleration } from "./encoder-acceleration";

const video = { width: 1920, height: 1080, bitrate: 8_000_000 };

describe("recordingAcceleration", () => {
  beforeEach(() => {
    canEncodeVideo.mockReset();
  });

  it("prefers the hardware encoder when it takes this exact video", async () => {
    canEncodeVideo.mockResolvedValue(true);
    expect(await recordingAcceleration(video)).toBe("prefer-hardware");
    expect(canEncodeVideo).toHaveBeenCalledExactlyOnceWith("avc", {
      ...video,
      hardwareAcceleration: "prefer-hardware",
      latencyMode: "realtime",
    });
  });

  it("leaves the choice to Chromium when there is no hardware encoder", async () => {
    canEncodeVideo.mockResolvedValue(false);
    expect(await recordingAcceleration(video)).toBe("no-preference");
  });

  it("leaves the choice to Chromium when the check itself fails", async () => {
    canEncodeVideo.mockRejectedValue(new TypeError("width must be a positive integer."));
    expect(await recordingAcceleration(video)).toBe("no-preference");
  });
});
