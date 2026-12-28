import { describe, expect, it } from "vitest";
import { PLAN_IDS, PLANS, planCopyValues } from "./plans";

/**
 * Pins the plan table. Changing a number here is a product decision — update
 * apps/documentation/src/content/docs/features/plans.md in the same change.
 */
describe("plan table", () => {
  it("has exactly free and pro, each with its own display key and the shared per-file caps", () => {
    expect(PLAN_IDS).toEqual(["free", "pro"]);
    expect(PLANS).toEqual({
      free: {
        id: "free",
        nameKey: "planFree",
        cloudStorageBytes: 250_000_000,
        maxVideoBytes: 1_000_000_000,
        maxScreenshotBytes: 25_000_000,
        requiresVerifiedEmail: true,
      },
      pro: {
        id: "pro",
        nameKey: "planPro",
        cloudStorageBytes: 15_000_000_000,
        maxVideoBytes: 1_000_000_000,
        maxScreenshotBytes: 25_000_000,
        requiresVerifiedEmail: true,
      },
    });
  });

  it("formats the copy values the messages interpolate", () => {
    expect(planCopyValues()).toEqual({
      freeCapacity: "250 MB",
      proCapacity: "15 GB",
      expansionCapacity: "1 GB",
      perVideo: "1 GB",
      perScreenshot: "25 MB",
    });
  });
});
