import { afterEach, describe, expect, it } from "vitest";
import type { StorageUsage } from "@shared/types/cloud-storage";
import {
  SWEEP_NUDGE_INTERVAL_MS,
  SWEEP_NUDGE_STORAGE_KEY,
  isFavouriteOnlyStamp,
  isSweepNudgeDue,
  readSweepNudgeShownAt,
  sweepAgeDays,
  sweepCloudOffer,
  sweepCloudRemainingBytes,
  sweepCloudUsedBytes,
  sweepDragDirection,
  sweepToastCounts,
  writeSweepNudgeShownAt,
} from "./sweep-logic";

const NOW = 1_800_000_000_000;
const MB = 1_000_000;

const USAGE: StorageUsage = {
  capacityBytes: 250 * MB,
  usedBytes: 100 * MB,
  reservedBytes: 20 * MB,
  availableBytes: 130 * MB,
  pendingUploads: 0,
  uploadsEnabled: true,
  cloudUploads: true,
};

const ITEM = { kind: "recording" as const, sizeBytes: 50 * MB, inCloud: false };

afterEach(() => {
  localStorage.removeItem(SWEEP_NUDGE_STORAGE_KEY);
});

describe("sweep nudge", () => {
  it("is due only with old captures and 30 days after the last showing", () => {
    expect(isSweepNudgeDue(null, NOW, 0)).toBe(false);
    expect(isSweepNudgeDue(null, NOW, 1)).toBe(true);
    expect(isSweepNudgeDue(NOW - SWEEP_NUDGE_INTERVAL_MS + 1, NOW, 2)).toBe(false);
    expect(isSweepNudgeDue(NOW - SWEEP_NUDGE_INTERVAL_MS, NOW, 2)).toBe(true);
    expect(isSweepNudgeDue(NOW + 1, NOW, 2)).toBe(false);
  });

  it("reads and writes the timestamp defensively", () => {
    expect(readSweepNudgeShownAt()).toBeNull();
    writeSweepNudgeShownAt(NOW);
    expect(readSweepNudgeShownAt()).toBe(NOW);
    localStorage.setItem(SWEEP_NUDGE_STORAGE_KEY, "not a number");
    expect(readSweepNudgeShownAt()).toBeNull();
  });
});

describe("sweepCloudOffer", () => {
  it("uploads when ready and the file fits after this session's planned uploads", () => {
    expect(sweepCloudOffer(ITEM, "ready", USAGE)).toEqual({ kind: "cloud" });
    expect(
      sweepCloudOffer(ITEM, "ready", USAGE, [{ kind: "recording", fileSizeBytes: 50 * MB }]),
    ).toEqual({ kind: "cloud" });
    // The second 50 MB recording plans past the 130 MB left after used + reserved.
    expect(
      sweepCloudOffer(ITEM, "ready", USAGE, [{ kind: "recording", fileSizeBytes: 120 * MB }]),
    ).toEqual({ kind: "refused", fit: { kind: "over-quota", missingBytes: 40 * MB } });
  });

  it("favourites only when uploads are paused, unavailable, unknown or a GIF", () => {
    for (const readiness of ["flag-off", "uploads-paused", "not-available", "unknown"] as const) {
      const offer = sweepCloudOffer(ITEM, readiness, USAGE);
      expect(offer).toEqual({ kind: "favourite-only" });
      expect(isFavouriteOnlyStamp(offer)).toBe(true);
    }
    for (const readiness of ["ready", "local-only", "signed-out", "email-unverified"] as const) {
      expect(sweepCloudOffer({ ...ITEM, kind: "gif" }, readiness, USAGE)).toEqual({
        kind: "favourite-only",
      });
    }
    expect(sweepCloudOffer(ITEM, "ready", null)).toEqual({ kind: "favourite-only" });
  });

  it("refuses too-big files before opening a readiness sheet", () => {
    expect(sweepCloudOffer({ ...ITEM, sizeBytes: 2_000_000_000 }, "local-only", USAGE)).toEqual({
      kind: "refused",
      fit: { kind: "too-big" },
    });
    expect(sweepCloudOffer({ ...ITEM, sizeBytes: 2_000_000_000 }, "signed-out", null)).toEqual({
      kind: "refused",
      fit: { kind: "too-big" },
    });
  });

  it("shows the readiness sheet for local-only, signed-out and unverified accounts", () => {
    expect(sweepCloudOffer(ITEM, "local-only", USAGE)).toEqual({
      kind: "sheet",
      mode: "local-only",
    });
    expect(sweepCloudOffer(ITEM, "signed-out", USAGE)).toEqual({
      kind: "sheet",
      mode: "signed-out",
    });
    expect(sweepCloudOffer(ITEM, "email-unverified", USAGE)).toEqual({
      kind: "sheet",
      mode: "email-unverified",
    });
  });

  it("an item already in the cloud never asks to upload or open a sheet", () => {
    expect(sweepCloudOffer({ ...ITEM, inCloud: true }, "ready", USAGE)).toEqual({
      kind: "cloud",
    });
    expect(sweepCloudOffer({ ...ITEM, inCloud: true }, "signed-out", USAGE)).toEqual({
      kind: "cloud",
    });
  });

  it("refuses an oversized file with too-big", () => {
    expect(
      sweepCloudOffer({ ...ITEM, kind: "screenshot", sizeBytes: 26 * MB }, "ready", USAGE),
    ).toEqual({ kind: "refused", fit: { kind: "too-big" } });
  });
});

describe("sweep helpers", () => {
  it("computes remaining Cloud bytes after planned uploads and rejects bad usage", () => {
    expect(sweepCloudRemainingBytes(USAGE, 0)).toBe(130 * MB);
    expect(sweepCloudRemainingBytes(USAGE, 50 * MB)).toBe(80 * MB);
    expect(sweepCloudRemainingBytes(USAGE, 500 * MB)).toBe(0);
    expect(sweepCloudRemainingBytes(null, 0)).toBeNull();
    expect(sweepCloudRemainingBytes({ ...USAGE, capacityBytes: Number.NaN }, 0)).toBeNull();
  });

  it("has nothing left to count down with no cap, and counts the used space instead", () => {
    const uncapped: StorageUsage = { ...USAGE, capacityBytes: null, availableBytes: null };
    expect(sweepCloudRemainingBytes(uncapped, 0)).toBeNull();
    expect(sweepCloudUsedBytes(uncapped, 0)).toBe(100 * MB);
    // With uploads planned, the figure is what will be there afterwards.
    expect(sweepCloudUsedBytes(uncapped, 50 * MB)).toBe(170 * MB);
    expect(sweepCloudOffer(ITEM, "ready", uncapped)).toEqual({ kind: "cloud" });
  });

  it("has no used-only figure for a capped or unknown server", () => {
    expect(sweepCloudUsedBytes(USAGE, 0)).toBeNull();
    expect(sweepCloudUsedBytes(null, 0)).toBeNull();
    const bad: StorageUsage = {
      ...USAGE,
      capacityBytes: null,
      availableBytes: null,
      usedBytes: Number.NaN,
    };
    expect(sweepCloudUsedBytes(bad, 0)).toBeNull();
  });

  it("leaves nothing with a cap of zero", () => {
    const zero: StorageUsage = { ...USAGE, capacityBytes: 0, availableBytes: 0 };
    expect(sweepCloudRemainingBytes(zero, 0)).toBe(0);
  });

  it("maps drag distance to directions with a 12px dead zone", () => {
    expect(sweepDragDirection(5, 5)).toBeNull();
    expect(sweepDragDirection(-11, 11)).toBeNull();
    expect(sweepDragDirection(40, 10)).toBe("right");
    expect(sweepDragDirection(-40, 10)).toBe("left");
    expect(sweepDragDirection(10, -40)).toBe("up");
    expect(sweepDragDirection(10, 40)).toBe("down");
  });

  it("counts whole days without going negative", () => {
    const DAY = 24 * 60 * 60 * 1000;
    expect(sweepAgeDays(NOW - 400 * DAY, NOW)).toBe(400);
    expect(sweepAgeDays(NOW + DAY, NOW)).toBe(0);
  });

  it("builds toast counts from what main applied", () => {
    expect(
      sweepToastCounts([
        { assetId: "a", action: "trash" },
        { assetId: "b", action: "deleteNow" },
        { assetId: "c", action: "keep" },
        { assetId: "d", action: "favoriteOnly" },
        { assetId: "e", action: "cloud", transferId: "t1" },
        { assetId: "f", action: "cloud", favoriteOnly: true },
      ]),
    ).toEqual({ trash: 1, deleted: 1, kept: 4, uploading: 1 });
  });
});
