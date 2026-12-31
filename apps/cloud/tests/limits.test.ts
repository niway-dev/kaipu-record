/** PLANS_ENFORCED and STORAGE_QUOTA_ENFORCED, and the commands that write subscription rows. */
import { PLANS } from "@kaipu/domain/constants";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { internal } from "../convex/_generated/api";
import { api, data, signedIn } from "./apiClient";
import { R2_ENV, stubBucket } from "./cloudBucket";
import { deployment, setupTestDeployment, type Deployment } from "./helpers";

setupTestDeployment(R2_ENV);
beforeEach(stubBucket);

const free = PLANS.free.cloudStorageBytes;
const pro = PLANS.pro.cloudStorageBytes;

const account = (t: Deployment) => signedIn(t, "ada@example.com");

async function limitsSeen(ada: Awaited<ReturnType<typeof account>>) {
  const entitlements = await data(await ada.call("/me/entitlements"));
  const storage = await data(await ada.call("/me/storage"));
  return {
    plan: entitlements.plan,
    watermarkRemoval: entitlements.features.watermarkRemoval,
    cloudStorageBytes: entitlements.features.cloudStorageBytes,
    capacityBytes: storage.capacityBytes,
    availableBytes: storage.availableBytes,
  };
}

const uncapped = { cloudStorageBytes: null, capacityBytes: null, availableBytes: null };
const capped = (bytes: number) => ({
  cloudStorageBytes: bytes,
  capacityBytes: bytes,
  availableBytes: bytes,
});

describe("limit flags", () => {
  it.each([
    ["unset", "", ""],
    ["false", "false", "false"],
  ])("enforces nothing when both are %s", async (_name, plans, quota) => {
    const t = deployment();
    const ada = await account(t);
    vi.stubEnv("PLANS_ENFORCED", plans);
    vi.stubEnv("STORAGE_QUOTA_ENFORCED", quota);

    expect(await limitsSeen(ada)).toEqual({ plan: "pro", watermarkRemoval: true, ...uncapped });
  });

  it("reads the plan from the subscription row only with PLANS_ENFORCED", async () => {
    const t = deployment();
    const ada = await account(t);
    vi.stubEnv("PLANS_ENFORCED", "true");

    expect(await limitsSeen(ada)).toEqual({ plan: "free", watermarkRemoval: false, ...uncapped });
  });

  it("caps storage only with STORAGE_QUOTA_ENFORCED", async () => {
    const t = deployment();
    const ada = await account(t);
    vi.stubEnv("STORAGE_QUOTA_ENFORCED", "true");

    expect(await limitsSeen(ada)).toEqual({ plan: "pro", watermarkRemoval: true, ...capped(pro) });
  });

  it("gives each plan its capacity with both", async () => {
    const t = deployment();
    const ada = await account(t);
    vi.stubEnv("PLANS_ENFORCED", "true");
    vi.stubEnv("STORAGE_QUOTA_ENFORCED", "true");
    expect(await limitsSeen(ada)).toEqual({
      plan: "free",
      watermarkRemoval: false,
      ...capped(free),
    });

    await t.mutation(internal.subscriptions.grantManual, { email: "ada@example.com" });

    expect(await limitsSeen(ada)).toEqual({ plan: "pro", watermarkRemoval: true, ...capped(pro) });
  });

  it.each(["PLANS_ENFORCED", "STORAGE_QUOTA_ENFORCED"])(
    "answers 503 when %s is neither true nor false",
    async (name) => {
      const t = deployment();
      const ada = await account(t);
      vi.stubEnv(name, "yes");

      const response = await ada.call("/me/storage");

      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({
        data: null,
        error: { message: "This server is not configured yet." },
      });
      expect((await api(t, "/health")).status).toBe(200);
    },
  );
});

describe("uploads past the free capacity", () => {
  const intent = () => ({
    assetId: crypto.randomUUID(),
    intentKey: crypto.randomUUID(),
    kind: "recording",
    title: "Long demo",
    contentType: "video/mp4",
    sizeBytes: free + 1,
    contentSha256: "47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=",
  });
  const upload = (ada: Awaited<ReturnType<typeof account>>) =>
    ada.call("/assets/upload-intents", { method: "POST", body: intent() });

  it("is accepted by a server with no cap", async () => {
    const t = deployment();
    const ada = await account(t);

    const response = await upload(ada);

    expect(response.status).toBe(201);
    expect(await data(await ada.call("/me/storage"))).toMatchObject({
      capacityBytes: null,
      availableBytes: null,
      reservedBytes: free + 1,
    });
  });

  it("is refused with the missing bytes by a server that enforces the quota", async () => {
    const t = deployment();
    const ada = await account(t);
    vi.stubEnv("PLANS_ENFORCED", "true");
    vi.stubEnv("STORAGE_QUOTA_ENFORCED", "true");

    const response = await upload(ada);

    expect(response.status).toBe(413);
    expect(await response.json()).toMatchObject({
      data: { kind: "quota-exceeded", missingBytes: 1 },
    });
  });
});

describe("operator commands", () => {
  const email = "ada@example.com";
  const rows = (t: Deployment) => t.run((ctx) => ctx.db.query("subscriptions").collect());
  const events = (t: Deployment) => t.run((ctx) => ctx.db.query("subscriptionEvents").collect());

  it("grants a manual plan once per account, then removes it", async () => {
    const t = deployment();
    const ada = await account(t);

    await t.mutation(internal.subscriptions.grantManual, { email });
    await t.mutation(internal.subscriptions.grantManual, { email, plan: "pro" });

    expect(await rows(t)).toMatchObject([
      { userId: ada.userId, plan: "pro", status: "active", provider: "manual" },
    ]);
    expect(await t.mutation(internal.subscriptions.revokeManual, { email })).toEqual({
      removed: true,
    });
    expect(await rows(t)).toEqual([]);
  });

  it("writes history with source command and months, and open-ended with no months", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-01-01T00:00:00Z") });
    const t = deployment();
    await account(t);

    const near = (actual: number | undefined, expected: number) => {
      expect(actual, "timestamp").toEqual(expect.any(Number));
      expect(Math.abs((actual as number) - expected)).toBeLessThan(1000);
    };

    await t.mutation(internal.subscriptions.grantManual, { email, months: 3 });
    const [firstRow] = await rows(t);
    const [granted] = await events(t);
    expect(firstRow).toMatchObject({ plan: "pro", status: "active", provider: "manual" });
    expect(granted).toMatchObject({
      kind: "granted",
      source: "command",
      plan: "pro",
      months: 3,
    });
    expect(granted?.periodStart).toBe(firstRow?.updatedAt);
    expect(granted?.createdAt).toBe(firstRow?.updatedAt);
    expect(firstRow?.currentPeriodEnd).toBe(granted?.periodEnd);
    near(granted?.periodStart, Date.UTC(2026, 0, 1));
    near(granted?.periodEnd, Date.UTC(2026, 3, 1));

    vi.setSystemTime(new Date("2026-02-01T00:00:00Z"));
    await t.mutation(internal.subscriptions.grantManual, { email, months: 6 });
    const [secondRow] = await rows(t);
    const renew = (await events(t)).find((event) => event.kind === "renewed");
    expect(renew).toMatchObject({ source: "command", plan: "pro", months: 6 });
    expect(renew?.periodStart).toBe(firstRow?.currentPeriodEnd);
    expect(renew?.periodEnd).toBe(secondRow?.currentPeriodEnd);
    near(renew?.createdAt, Date.UTC(2026, 1, 1));
    near(renew?.periodEnd, Date.UTC(2026, 9, 1));

    vi.setSystemTime(new Date("2026-02-15T00:00:00Z"));
    expect(await t.mutation(internal.subscriptions.revokeManual, { email })).toEqual({
      removed: true,
    });
    expect(await rows(t)).toEqual([]);
    const all = await events(t);
    expect(all).toHaveLength(3);
    const revoked = all.find((event) => event.kind === "revoked");
    expect(revoked).toMatchObject({ source: "command", plan: "pro" });
    expect(revoked?.months).toBeUndefined();
    expect(revoked?.periodStart).toBeUndefined();
    expect(revoked?.periodEnd).toBe(revoked?.createdAt);
    near(revoked?.periodEnd, Date.UTC(2026, 1, 15));

    vi.setSystemTime(new Date("2026-03-01T00:00:00Z"));
    const fresh = deployment();
    await account(fresh);
    await fresh.mutation(internal.subscriptions.grantManual, { email });
    const [openEvent] = await events(fresh);
    expect(openEvent).toMatchObject({
      kind: "granted",
      source: "command",
      plan: "pro",
    });
    expect(openEvent?.months).toBeUndefined();
    expect(openEvent?.periodEnd).toBeUndefined();
    near(openEvent?.periodStart, Date.UTC(2026, 2, 1));
    near(openEvent?.createdAt, Date.UTC(2026, 2, 1));
  });

  it("refuses an open-ended grant when months is passed, but keeps the bare command harmless", async () => {
    const t = deployment();
    const ada = await account(t);
    await t.mutation(internal.subscriptions.grantManual, { email });
    const before = await rows(t);
    const eventsBefore = await events(t);

    await expect(
      t.mutation(internal.subscriptions.grantManual, { email, months: 3 }),
    ).rejects.toThrow(/already has Pro with no end date.*revoke/);
    expect(await rows(t)).toEqual(before);
    expect(await events(t)).toEqual(eventsBefore);

    expect(await t.mutation(internal.subscriptions.grantManual, { email })).toEqual({
      userId: ada.userId,
      plan: "pro",
    });
    expect(await rows(t)).toEqual(before);
    expect(await events(t)).toEqual(eventsBefore);
  });

  it.each([0, -1, 1.5, 37])(
    "refuses months %s without writing a row or an event",
    async (months) => {
      const t = deployment();
      await account(t);

      await expect(
        t.mutation(internal.subscriptions.grantManual, { email, months }),
      ).rejects.toThrow(/months must be/);
      expect(await rows(t)).toEqual([]);
      expect(await events(t)).toEqual([]);
    },
  );

  it("refuses an unknown email", async () => {
    const t = deployment();

    await expect(
      t.mutation(internal.subscriptions.grantManual, { email: "nobody@example.com" }),
    ).rejects.toThrow(/nobody@example.com/);
  });

  it("names the plans when asked for one that does not exist", async () => {
    const t = deployment();
    await account(t);

    await expect(
      t.mutation(internal.subscriptions.grantManual, { email, plan: "gold" }),
    ).rejects.toMatchObject({ data: expect.stringContaining("free, pro") });
    expect(await rows(t)).toEqual([]);
  });

  it("never touches a row a billing provider wrote", async () => {
    const t = deployment();
    const ada = await account(t);
    await t.run((ctx) =>
      ctx.db.insert("subscriptions", {
        userId: ada.userId,
        plan: "pro",
        status: "active",
        provider: "stripe",
        providerRef: "sub_1",
        createdAt: 0,
        updatedAt: 0,
      }),
    );

    await expect(t.mutation(internal.subscriptions.grantManual, { email })).rejects.toThrow();
    await expect(t.mutation(internal.subscriptions.revokeManual, { email })).rejects.toThrow();
    expect(await rows(t)).toMatchObject([{ provider: "stripe", providerRef: "sub_1" }]);
  });
});

describe("plan mutations and history", () => {
  const email = "ada@example.com";

  it("returns provider_owned for all four writers and leaves a stripe row untouched", async () => {
    const t = deployment();
    const ada = await account(t);
    await t.run((ctx) =>
      ctx.db.insert("subscriptions", {
        userId: ada.userId,
        plan: "pro",
        status: "active",
        provider: "stripe",
        providerRef: "sub_1",
        createdAt: 0,
        updatedAt: 0,
      }),
    );

    expect(
      await t.mutation(internal.subscriptions.grantPlan, {
        userId: ada.userId,
        months: 3,
        expectedUpdatedAt: null,
      }),
    ).toEqual({ result: "provider_owned" });
    expect(
      await t.mutation(internal.subscriptions.revokePlan, {
        userId: ada.userId,
        expectedUpdatedAt: 0,
      }),
    ).toEqual({ result: "provider_owned" });
    await expect(t.mutation(internal.subscriptions.grantManual, { email })).rejects.toThrow(
      /managed by stripe/,
    );
    await expect(t.mutation(internal.subscriptions.revokeManual, { email })).rejects.toThrow(
      /managed by stripe/,
    );

    expect(await t.run((ctx) => ctx.db.query("subscriptions").collect())).toMatchObject([
      { provider: "stripe", providerRef: "sub_1", updatedAt: 0 },
    ]);
    expect(await t.run((ctx) => ctx.db.query("subscriptionEvents").collect())).toEqual([]);
  });

  it("entitlements lapse after currentPeriodEnd", async () => {
    const t = deployment();
    const ada = await account(t);
    vi.stubEnv("PLANS_ENFORCED", "true");
    vi.stubEnv("STORAGE_QUOTA_ENFORCED", "true");

    expect(
      await t.mutation(internal.subscriptions.grantPlan, {
        userId: ada.userId,
        months: 1,
        expectedUpdatedAt: null,
      }),
    ).toEqual({ result: "granted" });
    expect(await limitsSeen(ada)).toEqual({ plan: "pro", watermarkRemoval: true, ...capped(pro) });

    await t.run(async (ctx) => {
      const row = (await ctx.db.query("subscriptions").collect())[0]!;
      await ctx.db.patch(row._id, { currentPeriodEnd: Date.now() - 1 });
    });
    expect(await limitsSeen(ada)).toEqual({
      plan: "pro",
      watermarkRemoval: false,
      ...capped(free),
    });
  });
});
