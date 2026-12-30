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
