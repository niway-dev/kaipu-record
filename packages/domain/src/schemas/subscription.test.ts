import { describe, expect, it } from "vitest";

import {
  deriveEntitlements,
  FREE_ENTITLEMENTS,
  manualGrantPeriod,
  ManualGrantPeriodError,
  type SubscriptionBase,
} from "./subscription";

const NOW = new Date("2026-09-06T12:00:00Z");

function proSubscription(overrides: Partial<SubscriptionBase> = {}): SubscriptionBase {
  return {
    id: "sub-1",
    userId: "u1",
    plan: "pro",
    status: "active",
    currentPeriodEnd: null,
    provider: "manual",
    providerRef: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

describe("deriveEntitlements", () => {
  it("treats a user with no subscription row as free", () => {
    expect(deriveEntitlements(null, NOW)).toEqual({
      plan: "free",
      status: "active",
      currentPeriodEnd: null,
      features: { watermarkRemoval: false, cloudUploads: false, cloudStorageBytes: 250_000_000 },
    });
  });

  it("grants watermark removal to an active pro with no period end", () => {
    const result = deriveEntitlements(proSubscription(), NOW);
    expect(result.plan).toBe("pro");
    expect(result.features.watermarkRemoval).toBe(true);
  });

  it("grants while the current period has not ended", () => {
    const sub = proSubscription({ currentPeriodEnd: new Date("2026-10-01T00:00:00Z") });
    expect(deriveEntitlements(sub, NOW).features.watermarkRemoval).toBe(true);
  });

  it("revokes features once the period has ended, but still reports the plan name", () => {
    const sub = proSubscription({ currentPeriodEnd: new Date("2026-09-01T00:00:00Z") });
    const result = deriveEntitlements(sub, NOW);
    expect(result.plan).toBe("pro");
    expect(result.currentPeriodEnd).toEqual(new Date("2026-09-01T00:00:00Z"));
    expect(result.features.watermarkRemoval).toBe(false);
  });

  it("revokes features when the subscription is not active", () => {
    expect(
      deriveEntitlements(proSubscription({ status: "canceled" }), NOW).features.watermarkRemoval,
    ).toBe(false);
    expect(
      deriveEntitlements(proSubscription({ status: "past_due" }), NOW).features.watermarkRemoval,
    ).toBe(false);
  });

  it("never grants features on the free plan, even when active", () => {
    const sub = proSubscription({ plan: "free" });
    expect(deriveEntitlements(sub, NOW).features.watermarkRemoval).toBe(false);
  });
});

describe("manualGrantPeriod", () => {
  const NOW = new Date("2026-01-31T15:30:45.123Z");
  const inForce = proSubscription({
    currentPeriodEnd: new Date("2026-03-15T10:00:00Z"),
  });

  it("grants from now when there is no row, another plan or a lapsed row", () => {
    const cases = [
      null,
      proSubscription({ plan: "free", status: "active", currentPeriodEnd: null }),
      proSubscription({ currentPeriodEnd: new Date("2026-01-31T15:30:45.123Z") }),
      proSubscription({ status: "canceled", currentPeriodEnd: null }),
    ];
    for (const current of cases) {
      const period = manualGrantPeriod(current, "pro", 1, NOW);
      expect(period).toEqual({
        kind: "granted",
        start: NOW,
        end: new Date("2026-02-28T15:30:45.123Z"),
      });
    }
  });

  it("renews from the current end when the same plan is in force", () => {
    expect(manualGrantPeriod(inForce, "pro", 6, NOW)).toEqual({
      kind: "renewed",
      start: new Date("2026-03-15T10:00:00Z"),
      end: new Date("2026-09-15T10:00:00Z"),
    });
  });

  it("renews with no end date from now when months is null", () => {
    expect(manualGrantPeriod(inForce, "pro", null, NOW)).toEqual({
      kind: "renewed",
      start: NOW,
      end: null,
    });
    expect(manualGrantPeriod(null, "pro", null, NOW)).toEqual({
      kind: "granted",
      start: NOW,
      end: null,
    });
  });

  it("leaves an open-ended plan alone whatever months is", () => {
    const openEnded = proSubscription({ currentPeriodEnd: null });
    expect(manualGrantPeriod(openEnded, "pro", 3, NOW)).toEqual({ kind: "open-ended" });
    expect(manualGrantPeriod(openEnded, "pro", null, NOW)).toEqual({ kind: "open-ended" });
  });

  it("clamps calendar months in UTC to the last day, keeping the time of day", () => {
    expect(manualGrantPeriod(null, "pro", 1, NOW)).toMatchObject({
      end: new Date("2026-02-28T15:30:45.123Z"),
    });
    const leapDay = new Date("2028-01-31T23:59:59.999Z");
    expect(manualGrantPeriod(null, "pro", 1, leapDay)).toMatchObject({
      end: new Date("2028-02-29T23:59:59.999Z"),
    });
    const march = new Date("2026-03-31T08:00:00Z");
    expect(manualGrantPeriod(null, "pro", 1, march)).toMatchObject({
      end: new Date("2026-04-30T08:00:00Z"),
    });
  });

  it.each([0, -1, 1.5, 37, Number.NaN, Number.POSITIVE_INFINITY])("rejects months %s", (months) => {
    expect(() => manualGrantPeriod(null, "pro", months, NOW)).toThrow(ManualGrantPeriodError);
    expect(() => manualGrantPeriod(proSubscription(), "pro", months, NOW)).toThrow(
      ManualGrantPeriodError,
    );
  });
});

describe("cloud entitlements", () => {
  const now = new Date("2026-09-10T00:00:00Z");
  const pro = {
    id: "s1",
    userId: "u1",
    plan: "pro" as const,
    status: "active" as const,
    currentPeriodEnd: null,
    provider: "manual" as const,
    providerRef: null,
    createdAt: now,
    updatedAt: now,
  };

  it("free accounts get 250 MB; cloudUploads follows email verification, not the plan", () => {
    const e = deriveEntitlements(null, now, { cloudAccess: false });
    expect(e.features.cloudStorageBytes).toBe(250_000_000);
    expect(e.features.cloudUploads).toBe(false);
    expect(deriveEntitlements(null, now, { cloudAccess: true }).features.cloudUploads).toBe(true);
  });

  it("a verified free account gets exactly 250 MB of cloud (NIW2-232)", () => {
    const e = deriveEntitlements(null, now, { cloudAccess: true });
    expect(e.plan).toBe("free");
    expect(e.features.cloudUploads).toBe(true);
    expect(e.features.cloudStorageBytes).toBe(250_000_000);
  });

  it("pro in force gets 15 GB; a lapsed pro falls back to 250 MB", () => {
    expect(deriveEntitlements(pro, now, { cloudAccess: true }).features.cloudStorageBytes).toBe(
      15_000_000_000,
    );
    const lapsed = { ...pro, currentPeriodEnd: new Date("2026-01-01T00:00:00Z") };
    expect(deriveEntitlements(lapsed, now, { cloudAccess: true }).features.cloudStorageBytes).toBe(
      250_000_000,
    );
  });

  it("FREE_ENTITLEMENTS carries the cloud fields", () => {
    expect(FREE_ENTITLEMENTS.features).toEqual({
      watermarkRemoval: false,
      cloudUploads: false,
      cloudStorageBytes: 250_000_000,
    });
  });
});

describe("deriveEntitlements on a server that enforces only some limits", () => {
  const derive = (limits: { plans: boolean; storageQuota: boolean }, sub = null) =>
    deriveEntitlements(sub, NOW, { cloudAccess: true, limits });

  it("gives everyone the paid features when plans are not enforced", () => {
    expect(derive({ plans: false, storageQuota: true })).toEqual({
      plan: "pro",
      status: "active",
      currentPeriodEnd: null,
      features: {
        watermarkRemoval: true,
        cloudUploads: true,
        cloudStorageBytes: 15_000_000_000,
      },
    });
  });

  it("ignores a lapsed row when plans are not enforced", () => {
    const lapsed = proSubscription({ currentPeriodEnd: new Date("2026-09-01T00:00:00Z") });
    const result = deriveEntitlements(lapsed, NOW, {
      cloudAccess: true,
      limits: { plans: false, storageQuota: true },
    });
    expect(result.currentPeriodEnd).toBeNull();
    expect(result.features.watermarkRemoval).toBe(true);
  });

  it("reports no cap, not a large number, when the quota is not enforced", () => {
    expect(derive({ plans: true, storageQuota: false }).features).toEqual({
      watermarkRemoval: false,
      cloudUploads: true,
      cloudStorageBytes: null,
    });
    expect(derive({ plans: false, storageQuota: false }).features.cloudStorageBytes).toBeNull();
  });

  it("takes both from the subscription row when both are enforced", () => {
    expect(
      deriveEntitlements(proSubscription(), NOW, {
        cloudAccess: true,
        limits: { plans: true, storageQuota: true },
      }).features.cloudStorageBytes,
    ).toBe(15_000_000_000);
  });
});
