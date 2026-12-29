import { afterEach, describe, expect, it } from "vitest";
import { setActiveFlagOverrides } from "../../flag-overrides";
import {
  cloudUploadsEnabled,
  reportCloudUploadsFlag,
  resetCloudUploadsFlagForTest,
  resolveCloudUploadsEnabled,
} from "./flag";

afterEach(() => {
  setActiveFlagOverrides({});
  resetCloudUploadsFlagForTest();
});

describe("reportCloudUploadsFlag", () => {
  it("keeps the latest renderer report while an override is active", () => {
    resetCloudUploadsFlagForTest();
    setActiveFlagOverrides({ "cloud-uploads": true });
    reportCloudUploadsFlag(true);
    expect(cloudUploadsEnabled("linux")).toBe(true);
    setActiveFlagOverrides({ "cloud-uploads": false });
    reportCloudUploadsFlag(false);
    expect(cloudUploadsEnabled("linux")).toBe(false);
    setActiveFlagOverrides({});
    expect(cloudUploadsEnabled("linux")).toBe(false);
    reportCloudUploadsFlag(true);
    expect(cloudUploadsEnabled("linux")).toBe(true);
  });
});

describe("resolveCloudUploadsEnabled", () => {
  it("is off by default on every OS and platform", () => {
    for (const platform of ["darwin", "win32", "linux"] as const) {
      expect(
        resolveCloudUploadsEnabled({
          platform,
          override: undefined,
          reported: null,
          adminMode: false,
        }),
      ).toBe(false);
    }
  });

  it("prefers a dev override over everything, then the renderer report, then Admin mode", () => {
    expect(
      resolveCloudUploadsEnabled({
        platform: "darwin",
        override: false,
        reported: true,
        adminMode: true,
      }),
    ).toBe(false);
    expect(
      resolveCloudUploadsEnabled({
        platform: "darwin",
        override: true,
        reported: false,
        adminMode: false,
      }),
    ).toBe(true);
    expect(
      resolveCloudUploadsEnabled({
        platform: "darwin",
        override: undefined,
        reported: false,
        adminMode: true,
      }),
    ).toBe(false);
    expect(
      resolveCloudUploadsEnabled({
        platform: "darwin",
        override: undefined,
        reported: true,
        adminMode: false,
      }),
    ).toBe(true);
    expect(
      resolveCloudUploadsEnabled({
        platform: "linux",
        override: undefined,
        reported: null,
        adminMode: true,
      }),
    ).toBe(true);
  });
});
