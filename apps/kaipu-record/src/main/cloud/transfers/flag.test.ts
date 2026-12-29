import { describe, expect, it } from "vitest";
import { resolveCloudUploadsEnabled } from "./flag";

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
