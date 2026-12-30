import { describe, expect, it } from "vitest";
import { maxBytesForKind, MAX_SCREENSHOT_BYTES, MAX_VIDEO_BYTES } from "@kaipu/domain/constants";
import { fitsIn as domainFitsIn, type CapacityView } from "@kaipu/domain/capacity";
import type { AuthStatus } from "./types/auth";
import type { StorageUsage } from "./types/cloud-storage";
import {
  CLOUD_MAX_SCREENSHOT_BYTES,
  CLOUD_MAX_VIDEO_BYTES,
  cloudReadiness,
  isTransferCancellable,
  isTransferRetryable,
  uploadFit,
  fitsIn,
} from "./cloud-transfers-selectors";

const SIGNED_IN: AuthStatus = {
  kind: "signed-in",
  userId: "u1",
  email: "a@b",
  name: "A",
  entitlements: {
    plan: "free",
    status: "active",
    currentPeriodEnd: null,
    features: { watermarkRemoval: false, cloudUploads: true, cloudStorageBytes: 250_000_000 },
  },
};

const USAGE: StorageUsage = {
  capacityBytes: 250_000_000,
  usedBytes: 100_000_000,
  reservedBytes: 0,
  availableBytes: 150_000_000,
  pendingUploads: 0,
  uploadsEnabled: true,
  cloudUploads: true,
};

function usageView(usage: StorageUsage = USAGE): CapacityView {
  return { kind: "usage", usage, staleSince: null, suspended: !usage.uploadsEnabled };
}

function readiness(
  overrides: Partial<Parameters<typeof cloudReadiness>[0]> = {},
): ReturnType<typeof cloudReadiness> {
  return cloudReadiness({
    flagOn: true,
    auth: SIGNED_IN,
    uploadMode: "manual",
    capacity: usageView(),
    ...overrides,
  });
}

describe("cloudReadiness", () => {
  it("is ready with the flag on, a verified account and Manual", () => {
    expect(readiness()).toBe("ready");
  });

  it("treats a saved Automatic as Manual", () => {
    expect(readiness({ uploadMode: "automatic" })).toBe("ready");
  });

  it("is flag-off before any other input matters", () => {
    expect(readiness({ flagOn: false, auth: null, uploadMode: null })).toBe("flag-off");
  });

  it("is unknown while auth or settings load", () => {
    expect(readiness({ auth: null })).toBe("unknown");
    expect(readiness({ uploadMode: null })).toBe("unknown");
  });

  it("is unknown for an offline account whose token could not be verified", () => {
    expect(readiness({ auth: { kind: "unknown" } })).toBe("unknown");
  });

  it("is signed-out when signed out or when the session expired", () => {
    expect(readiness({ auth: { kind: "signed-out" } })).toBe("signed-out");
    expect(readiness({ capacity: { kind: "session-expired" } })).toBe("signed-out");
    expect(readiness({ capacity: { kind: "signed-out" } })).toBe("signed-out");
  });

  it("is email-unverified when the capacity query reports no cloud access", () => {
    expect(readiness({ capacity: { kind: "beta-unavailable" } })).toBe("email-unverified");
    expect(readiness({ capacity: usageView({ ...USAGE, cloudUploads: false }) })).toBe(
      "email-unverified",
    );
  });

  it("is local-only in Local only mode", () => {
    expect(readiness({ uploadMode: "local-only" })).toBe("local-only");
  });

  it("is uploads-paused when the operator paused uploads", () => {
    expect(readiness({ capacity: usageView({ ...USAGE, uploadsEnabled: false }) })).toBe(
      "uploads-paused",
    );
  });

  it("is not-available when the server has no storage endpoint", () => {
    expect(readiness({ capacity: { kind: "not-available" } })).toBe("not-available");
  });

  it("is unknown for loading or failed capacity queries", () => {
    expect(readiness({ capacity: { kind: "loading" } })).toBe("unknown");
    expect(readiness({ capacity: { kind: "error" } })).toBe("unknown");
  });
});

describe("uploadFit", () => {
  it("pins its per-file caps to the domain constants", () => {
    expect(CLOUD_MAX_VIDEO_BYTES).toBe(MAX_VIDEO_BYTES);
    expect(CLOUD_MAX_SCREENSHOT_BYTES).toBe(MAX_SCREENSHOT_BYTES);
    expect(CLOUD_MAX_VIDEO_BYTES).toBe(maxBytesForKind("recording"));
    expect(CLOUD_MAX_SCREENSHOT_BYTES).toBe(maxBytesForKind("screenshot"));
  });

  it("fits a file that the remaining quota covers", () => {
    expect(uploadFit({ kind: "recording", fileSizeBytes: 150_000_000 }, USAGE)).toEqual({
      kind: "fits",
    });
  });

  it("is too-big over the per-kind cap even with room in the quota", () => {
    expect(uploadFit({ kind: "recording", fileSizeBytes: MAX_VIDEO_BYTES + 1 }, USAGE)).toEqual({
      kind: "too-big",
    });
    expect(
      uploadFit({ kind: "screenshot", fileSizeBytes: MAX_SCREENSHOT_BYTES + 1 }, USAGE),
    ).toEqual({ kind: "too-big" });
  });

  it("reports over-quota with the missing bytes, including reserved and overage", () => {
    const full: StorageUsage = {
      ...USAGE,
      usedBytes: 200_000_000,
      reservedBytes: 40_000_000,
    };
    expect(uploadFit({ kind: "screenshot", fileSizeBytes: 15_000_000 }, full)).toEqual({
      kind: "over-quota",
      missingBytes: 5_000_000,
    });
  });

  it("is unknown without a loaded quota or with an unusable size", () => {
    expect(uploadFit({ kind: "recording", fileSizeBytes: 1_000 }, null)).toEqual({
      kind: "unknown",
    });
    expect(uploadFit({ kind: "recording", fileSizeBytes: 0 }, USAGE)).toEqual({ kind: "unknown" });
  });

  it("fits any file under the per-kind cap when the server has no cap", () => {
    const uncapped: StorageUsage = {
      ...USAGE,
      capacityBytes: null,
      availableBytes: null,
      usedBytes: 900_000_000_000,
    };
    expect(uploadFit({ kind: "recording", fileSizeBytes: MAX_VIDEO_BYTES }, uncapped)).toEqual({
      kind: "fits",
    });
    // The server still refuses files above its per-file limit.
    expect(uploadFit({ kind: "recording", fileSizeBytes: MAX_VIDEO_BYTES + 1 }, uncapped)).toEqual({
      kind: "too-big",
    });
    expect(
      uploadFit({ kind: "recording", fileSizeBytes: 1_000 }, { ...uncapped, usedBytes: -1 }),
    ).toEqual({ kind: "unknown" });
  });

  it.each([
    ["capacity", { capacityBytes: null }],
    ["available", { availableBytes: null }],
  ])("is unknown, not uncapped, when only %s is null", (_, half) => {
    expect(uploadFit({ kind: "recording", fileSizeBytes: 1_000 }, { ...USAGE, ...half })).toEqual({
      kind: "unknown",
    });
  });

  it("refuses against a cap of zero", () => {
    const zero: StorageUsage = {
      ...USAGE,
      capacityBytes: 0,
      availableBytes: 0,
      usedBytes: 0,
      reservedBytes: 0,
    };
    expect(uploadFit({ kind: "recording", fileSizeBytes: 1_000 }, zero)).toEqual({
      kind: "over-quota",
      missingBytes: 1_000,
    });
  });

  it("is unknown for NaN, Infinity or negative usage numbers", () => {
    const invalid: Partial<StorageUsage>[] = [
      { capacityBytes: Number.NaN },
      { capacityBytes: Number.POSITIVE_INFINITY },
      { capacityBytes: -1 },
      { usedBytes: Number.NaN },
      { usedBytes: Number.POSITIVE_INFINITY },
      { usedBytes: -1 },
      { reservedBytes: Number.NaN },
      { reservedBytes: Number.NEGATIVE_INFINITY },
      { reservedBytes: -1 },
      { availableBytes: Number.NaN },
      { availableBytes: Number.POSITIVE_INFINITY },
      { availableBytes: -1 },
    ];
    for (const overrides of invalid) {
      expect(
        uploadFit({ kind: "recording", fileSizeBytes: 1_000 }, { ...USAGE, ...overrides }),
      ).toEqual({ kind: "unknown" });
    }
  });
});

describe("fitsIn", () => {
  it.each([
    [0, 0],
    [1, 0],
    [999, 1_000],
    [1_000, 1_000],
    [1_001, 1_000],
    [1, -1],
    [Number.MAX_SAFE_INTEGER, null],
  ])("answers as the domain helper does for %d in %s", (needed, available) => {
    expect(fitsIn(needed, available)).toBe(domainFitsIn(needed, available));
  });
});

describe("transfer state controls", () => {
  it("matches the controls for Cancel and Retry", () => {
    expect(isTransferCancellable("queued")).toBe(true);
    expect(isTransferCancellable("uploading")).toBe(true);
    expect(isTransferCancellable("paused-offline")).toBe(true);
    expect(isTransferCancellable("failed")).toBe(true);
    expect(isTransferCancellable("verifying")).toBe(false);
    expect(isTransferCancellable("paused-auth")).toBe(false);
    expect(isTransferCancellable("cancelling")).toBe(false);
    expect(isTransferRetryable("interrupted")).toBe(true);
    expect(isTransferRetryable("failed")).toBe(true);
    expect(isTransferRetryable("queued")).toBe(false);
  });
});
