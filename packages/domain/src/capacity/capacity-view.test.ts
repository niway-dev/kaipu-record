import { describe, expect, it } from "vitest";
import type { StorageUsage } from "../schemas/cloud-asset";
import { formatBytesDecimal } from "../constants/cloud-limits";
import {
  barSegments,
  committedPercent,
  fitsIn,
  isAlmostFull,
  isOverQuota,
  toCapacityView,
} from "./capacity-view";

const USAGE: StorageUsage = {
  capacityBytes: 1_000_000_000,
  usedBytes: 610_000_000,
  reservedBytes: 130_000_000,
  availableBytes: 260_000_000,
  pendingUploads: 1,
  uploadsEnabled: true,
  cloudUploads: true,
};

describe("toCapacityView", () => {
  it("is loading before any answer", () => {
    expect(toCapacityView(null)).toEqual({ kind: "loading" });
  });

  it("passes failures through without inventing usage", () => {
    expect(toCapacityView({ kind: "error" })).toEqual({ kind: "error" });
    expect(toCapacityView({ kind: "session-expired" })).toEqual({ kind: "session-expired" });
    expect(toCapacityView({ kind: "not-available" })).toEqual({ kind: "not-available" });
  });

  it("marks a stale answer with its fetch time", () => {
    expect(toCapacityView({ kind: "stale", usage: USAGE, fetchedAt: 5 })).toEqual({
      kind: "usage",
      usage: USAGE,
      staleSince: 5,
      suspended: false,
    });
  });

  it("promotes no cloud access to beta-unavailable, before any bar", () => {
    expect(
      toCapacityView({ kind: "ok", usage: { ...USAGE, cloudUploads: false }, fetchedAt: 1 }),
    ).toEqual({ kind: "beta-unavailable" });
  });

  it("flags globally suspended uploads while keeping the numbers", () => {
    const view = toCapacityView({
      kind: "ok",
      usage: { ...USAGE, uploadsEnabled: false },
      fetchedAt: 1,
    });
    expect(view).toMatchObject({ kind: "usage", suspended: true, staleSince: null });
  });
});

describe("barSegments", () => {
  it("splits used and reserved as percentages of capacity", () => {
    const { used, reserved } = barSegments(USAGE);
    expect(used).toBeCloseTo(61);
    expect(reserved).toBeCloseTo(13);
  });

  it("never overflows the track on inconsistent numbers", () => {
    const s = barSegments({ ...USAGE, usedBytes: 900_000_000, reservedBytes: 500_000_000 });
    expect(s.used + s.reserved).toBeLessThanOrEqual(100);
    expect(barSegments({ ...USAGE, capacityBytes: 0 })).toEqual({ used: 100, reserved: 0 });
  });
});

describe("formatBytesDecimal", () => {
  it("uses decimal units", () => {
    expect(formatBytesDecimal(1_000_000_000)).toBe("1 GB");
    expect(formatBytesDecimal(610_000_000)).toBe("610 MB");
    expect(formatBytesDecimal(1_500_000)).toBe("1.5 MB");
    expect(formatBytesDecimal(999)).toBe("999 B");
  });
});

describe("over quota and the almost-full notice", () => {
  it("is over quota only when committed bytes exceed the capacity", () => {
    expect(isOverQuota(USAGE)).toBe(false);
    expect(isOverQuota({ ...USAGE, usedBytes: 1_000_000_000, reservedBytes: 0 })).toBe(false);
    expect(isOverQuota({ ...USAGE, usedBytes: 1_200_000_000, reservedBytes: 0 })).toBe(true);
    expect(isOverQuota({ ...USAGE, usedBytes: 900_000_000, reservedBytes: 200_000_000 })).toBe(
      true,
    );
  });

  it("counts reserved bytes toward the committed share", () => {
    expect(committedPercent(USAGE)).toBeCloseTo(74);
    expect(committedPercent({ ...USAGE, capacityBytes: 0 })).toBe(100);
    // An empty account under a cap of zero is full: nothing more fits.
    const empty = { ...USAGE, capacityBytes: 0, usedBytes: 0, reservedBytes: 0 };
    expect(isAlmostFull(empty)).toBe(true);
  });

  it("warns passively from 90% committed, but not when already over quota", () => {
    const at = (used: number, reserved = 0): StorageUsage => ({
      ...USAGE,
      usedBytes: used,
      reservedBytes: reserved,
    });
    expect(isAlmostFull(at(899_999_999))).toBe(false);
    expect(isAlmostFull(at(900_000_000))).toBe(true);
    expect(isAlmostFull(at(800_000_000, 100_000_000))).toBe(true);
    expect(isAlmostFull(at(1_000_000_000))).toBe(true);
    expect(isAlmostFull(at(1_000_000_001))).toBe(false);
  });

  it("clamps the bar at 100% when over quota", () => {
    const s = barSegments({ ...USAGE, usedBytes: 1_400_000_000, reservedBytes: 100_000_000 });
    expect(s).toEqual({ used: 100, reserved: 0 });
  });
});

describe("a server with no cap", () => {
  const uncapped: StorageUsage = {
    ...USAGE,
    capacityBytes: null,
    availableBytes: null,
    usedBytes: 900_000_000_000,
  };

  it("draws no bar, is never over quota and never almost full", () => {
    expect(barSegments(uncapped)).toEqual({ used: 0, reserved: 0 });
    expect(committedPercent(uncapped)).toBe(0);
    expect(isOverQuota(uncapped)).toBe(false);
    expect(isAlmostFull(uncapped)).toBe(false);
  });

  it("keeps the usage view, with the numbers as the server sent them", () => {
    expect(toCapacityView({ kind: "ok", usage: uncapped, fetchedAt: 1 })).toMatchObject({
      kind: "usage",
      usage: { capacityBytes: null, availableBytes: null },
    });
  });
});

describe("fitsIn", () => {
  it("fits anything when there is no cap", () => {
    expect(fitsIn(1_000_000_000_000, null)).toBe(true);
  });

  it("fits nothing in a cap of zero", () => {
    expect(fitsIn(1, 0)).toBe(false);
  });

  it("fits up to and including the available bytes", () => {
    expect(fitsIn(100, 100)).toBe(true);
    expect(fitsIn(101, 100)).toBe(false);
  });
});
