import { describe, expect, it } from "vitest";
import {
  captureWhileRecordingEnabled,
  resolveCaptureWhileRecording,
  setReportedCaptureWhileRecording,
} from "./capture-while-recording";

describe("resolveCaptureWhileRecording", () => {
  it("is off by default", () => {
    expect(
      resolveCaptureWhileRecording({ platform: "darwin", override: undefined, reported: false }),
    ).toBe(false);
  });
  it("follows the reported flag on macOS", () => {
    expect(
      resolveCaptureWhileRecording({ platform: "darwin", override: undefined, reported: true }),
    ).toBe(true);
  });
  it("lets a local override win over the reported flag", () => {
    expect(
      resolveCaptureWhileRecording({ platform: "darwin", override: false, reported: true }),
    ).toBe(false);
    expect(
      resolveCaptureWhileRecording({ platform: "darwin", override: true, reported: false }),
    ).toBe(true);
  });
  it("uses platform default and admin mode before renderer reports", () => {
    // `reported: null` is the state before the renderer has reported anything. On darwin the
    // platform default is on, so admin mode is not needed to open the feature.
    expect(
      resolveCaptureWhileRecording({ platform: "darwin", override: undefined, reported: null }),
    ).toBe(true);
    expect(
      resolveCaptureWhileRecording({
        platform: "darwin",
        override: undefined,
        reported: null,
        adminMode: true,
      }),
    ).toBe(true);
    // Admin mode never opens the feature outside macOS.
    expect(
      resolveCaptureWhileRecording({
        platform: "win32",
        override: undefined,
        reported: null,
        adminMode: true,
      }),
    ).toBe(false);
    // A reported value wins over admin mode, and an override wins over both.
    expect(
      resolveCaptureWhileRecording({
        platform: "darwin",
        override: undefined,
        reported: false,
        adminMode: true,
      }),
    ).toBe(false);
    expect(
      resolveCaptureWhileRecording({
        platform: "darwin",
        override: false,
        reported: null,
        adminMode: true,
      }),
    ).toBe(false);
  });
  it("is never on outside macOS", () => {
    for (const platform of ["win32", "linux"] as const) {
      expect(resolveCaptureWhileRecording({ platform, override: true, reported: true })).toBe(
        false,
      );
    }
  });
});

describe("Admin mode and the platform check (features/admin-mode)", () => {
  // Admin mode forces the renderer's resolved `capture-while-recording` flag to true, and the
  // renderer reports that value to main. The flag only opens the feature; the platform check
  // still has the last word.
  it("stays off outside macOS even when Admin mode forced the reported flag on", () => {
    setReportedCaptureWhileRecording(true);
    try {
      expect(captureWhileRecordingEnabled("darwin")).toBe(true);
      expect(captureWhileRecordingEnabled("win32")).toBe(false);
      expect(captureWhileRecordingEnabled("linux")).toBe(false);
    } finally {
      setReportedCaptureWhileRecording(null);
    }
  });
});
