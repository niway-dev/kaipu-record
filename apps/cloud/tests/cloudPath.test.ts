/** The cloud path on Convex: reservations, access, the upload switch and the operator actions. */
import { createUploadIntent } from "@kaipu/application";
import { createUploadIntentSchema, FREE_ENTITLEMENTS } from "@kaipu/domain/schemas";
import type { IStorageService } from "@kaipu/domain/services";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { internal } from "../convex/_generated/api";
import { ConvexCloudAssetRepository } from "../convex/lib/cloudAssetRepository";
import { bucket, R2_ENV, stubBucket } from "./cloudBucket";
import { emptyDeployment, runCtx } from "./cloudHarness";
import {
  browser,
  deployment,
  EMAIL_ENV,
  events,
  network,
  setEmailVerified,
  setupTestDeployment,
  signUp,
  userByEmail,
  type Deployment,
} from "./helpers";

setupTestDeployment({ ...EMAIL_ENV, ...R2_ENV });
beforeEach(stubBucket);

const SHA = "47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=";
/** Past the ticket TTL (5 minutes) and its grace (3 hours). */
const AFTER_WINDOW_MS = (3 * 60 + 6) * 60_000;

const intent = (overrides: Record<string, unknown> = {}) => ({
  assetId: crypto.randomUUID(),
  intentKey: crypto.randomUUID(),
  kind: "recording",
  title: "A private title",
  contentType: "video/mp4",
  sizeBytes: 600,
  contentSha256: SHA,
  ...overrides,
});

async function account(t: Deployment, email: string, verified = true): Promise<string> {
  await signUp(browser(t), email);
  const user = await userByEmail(t, email);
  await setEmailVerified(t, user._id, verified);
  return user._id;
}

const reservation = (userId: string, overrides: Record<string, unknown> = {}) => ({
  userId,
  assetId: crypto.randomUUID(),
  intentKey: crypto.randomUUID(),
  revisionId: crypto.randomUUID(),
  kind: "recording" as const,
  title: "Demo",
  durationSeconds: 1,
  derivedFromAssetId: null,
  storageKey: `videos/${userId}/a/${crypto.randomUUID()}.mp4`,
  thumbnailKey: null,
  contentType: "video/mp4",
  sizeBytes: 600,
  thumbnailBytes: 0,
  contentSha256: SHA,
  reservedBytes: 600,
  ticketExpiresAt: new Date(Date.now() + 300_000),
  capacityBytes: 1000,
  maxPending: 3,
  ...overrides,
});

describe("reservations", () => {
  it("lets exactly one of two concurrent reservations that exceed the quota through", async () => {
    const assets = new ConvexCloudAssetRepository(runCtx(emptyDeployment()));

    const outcomes = await Promise.all([
      assets.reserve(reservation("u1")),
      assets.reserve(reservation("u1")),
    ]);

    expect(outcomes.map((o) => o.kind).sort()).toEqual(["quota-exceeded", "reserved"]);
    expect(await assets.usage("u1")).toEqual({
      usedBytes: 0,
      reservedBytes: 600,
      pendingUploads: 1,
    });
  });

  it("moves the current pointer only to a newer revision", async () => {
    vi.useFakeTimers({ now: new Date("2026-11-01T00:00:00Z"), toFake: ["Date"] });
    const assets = new ConvexCloudAssetRepository(runCtx(emptyDeployment()));
    const assetId = crypto.randomUUID();
    const older = reservation("u1", { assetId, capacityBytes: 10_000 });
    await assets.reserve(older);
    vi.setSystemTime(Date.now() + 1000);
    const newer = reservation("u1", { assetId, capacityBytes: 10_000 });
    await assets.reserve(newer);

    await assets.markReady("u1", newer.revisionId, new Date());
    await assets.markReady("u1", older.revisionId, new Date());

    expect((await assets.findAsset("u1", assetId))?.asset.currentRevisionId).toBe(newer.revisionId);
  });

  it("does not confirm an upload whose asset was deleted in flight", async () => {
    const t = emptyDeployment();
    const assets = new ConvexCloudAssetRepository(runCtx(t));
    const pending = reservation("u1");
    await assets.reserve(pending);
    await t.run(async (ctx) => {
      const asset = await ctx.db.query("cloudAssets").first();
      await ctx.db.patch(asset!._id, { deletedAt: Date.now() });
    });

    expect(await assets.markReady("u1", pending.revisionId, new Date())).toBeNull();
    expect(await assets.usage("u1")).toEqual({
      usedBytes: 0,
      reservedBytes: 600,
      pendingUploads: 1,
    });
  });

  it("releases the reservation when the ticket cannot be signed", async () => {
    const assets = new ConvexCloudAssetRepository(runCtx(emptyDeployment()));
    const storage = {
      createUploadTicket: async () => {
        throw new Error("signing failed");
      },
    } as unknown as IStorageService;

    await expect(
      createUploadIntent({
        assets,
        access: {
          hasAccess: async () => true,
          getControl: async () => ({ uploadsEnabled: true }),
        },
        storage,
        userId: "u1",
        entitlements: {
          ...FREE_ENTITLEMENTS,
          features: { ...FREE_ENTITLEMENTS.features, cloudUploads: true },
        },
        input: createUploadIntentSchema.parse(intent()),
      }),
    ).rejects.toThrow("signing failed");

    expect(await assets.usage("u1")).toEqual({
      usedBytes: 0,
      reservedBytes: 0,
      pendingUploads: 0,
    });
  });

  it("rebuilds drifted counters from the revision rows", async () => {
    const t = emptyDeployment();
    const assets = new ConvexCloudAssetRepository(runCtx(t));
    const ready = reservation("u1", { capacityBytes: 10_000 });
    await assets.reserve(ready);
    await assets.markReady("u1", ready.revisionId, new Date());
    await assets.reserve(reservation("u1", { capacityBytes: 10_000, reservedBytes: 400 }));
    await t.run(async (ctx) => {
      const row = await ctx.db.query("cloudStorageAccounts").first();
      await ctx.db.patch(row!._id, { usedBytes: 9, reservedBytes: 9, pendingUploads: 9 });
    });

    expect(await assets.reconcile("u1")).toEqual({
      usedBytes: 600,
      reservedBytes: 400,
      pendingUploads: 1,
    });
  });

  it("pages assets created in the same millisecond without losing or repeating one", async () => {
    vi.useFakeTimers({ now: new Date("2026-11-01T00:00:00Z"), toFake: ["Date"] });
    const assets = new ConvexCloudAssetRepository(runCtx(emptyDeployment()));
    const ids = [1, 2, 3, 4, 5].map((n) => `00000000-0000-4000-8000-00000000000${n}`);
    for (const assetId of ids) {
      const data = reservation("u1", { assetId, capacityBytes: 10_000 });
      await assets.reserve(data);
      await assets.markReady("u1", data.revisionId, new Date());
    }

    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page = await assets.listAssets("u1", { cursor, limit: 2 });
      seen.push(...page.items.map((item) => item.asset.assetId));
      cursor = page.nextCursor;
    } while (cursor);

    expect(seen).toEqual([...ids].reverse());
  });
});

describe("access", () => {
  it("requires a verified email, and an account that exists", async () => {
    const t = deployment();
    const userId = await account(t, "a@example.com", false);
    const hasAccess = () => t.query(internal.cloud.access.hasAccess, { userId });

    expect(await hasAccess()).toBe(false);
    await setEmailVerified(t, userId, true);
    expect(await hasAccess()).toBe(true);
    expect(await t.query(internal.cloud.access.hasAccess, { userId: "nobody" })).toBe(false);
  });

  it("does not ask for a verified email on a deployment that sends none", async () => {
    vi.stubEnv("EMAIL_PROVIDER", "none");
    const t = deployment();
    const userId = await account(t, "a@example.com", false);

    expect(await t.query(internal.cloud.access.hasAccess, { userId })).toBe(true);
  });

  it("refuses new uploads while the switch is off, and allows them with no row", async () => {
    const t = deployment();
    const userId = await account(t, "a@example.com");
    const create = () =>
      t.action(internal.cloud.operations.createIntent, { userId, input: intent() });

    await expect(create()).resolves.toMatchObject({ status: "reserved" });
    await t.mutation(internal.cloud.access.setUploadsEnabled, { enabled: false });
    await expect(create()).rejects.toThrow(/temporarily disabled/);
    await t.mutation(internal.cloud.access.setUploadsEnabled, { enabled: true });
    await expect(create()).resolves.toMatchObject({ status: "reserved" });
  });
});

describe("operator actions", () => {
  it("reserves, signs, confirms, lists, downloads and deletes, logging no key or title", async () => {
    vi.useFakeTimers({ now: new Date("2026-11-01T00:00:00Z"), toFake: ["Date"] });
    const t = deployment();
    const userId = await account(t, "a@example.com");
    const input = intent();

    const created = (await t.action(internal.cloud.operations.createIntent, {
      userId,
      input,
    })) as { revisionId: string; ticket: { url: string; headers: Record<string, string> } };
    const url = new URL(created.ticket.url);
    expect(url.host).toBe("r2.test");
    expect(url.searchParams.get("X-Amz-Expires")).toBe("300");
    expect(url.searchParams.get("X-Amz-SignedHeaders")).toBe(
      "content-length;content-type;host;if-none-match;x-amz-checksum-sha256",
    );

    const key = url.pathname.replace("/bucket/", "");
    bucket.put(key, { size: 600, contentType: "video/mp4", sha256: SHA });
    const ids = { userId, assetId: input.assetId };
    await t.action(internal.cloud.operations.confirm, {
      ...ids,
      revisionId: created.revisionId,
    });
    await expect(t.action(internal.cloud.operations.list, { userId })).resolves.toMatchObject({
      items: [{ assetId: input.assetId }],
    });
    await expect(t.action(internal.cloud.operations.usage, { userId })).resolves.toMatchObject({
      usedBytes: 600,
      reservedBytes: 0,
    });
    const download = (await t.action(internal.cloud.operations.downloadUrl, ids)) as {
      downloadUrl: string;
    };
    expect(new URL(download.downloadUrl).searchParams.get("X-Amz-Expires")).toBe("600");

    // The ticket could still write, so the object stays for the retry job.
    await expect(t.action(internal.cloud.operations.remove, ids)).resolves.toMatchObject({
      deleted: true,
      physicallyRemoved: false,
    });
    expect(bucket.objects.has(key)).toBe(true);
    vi.setSystemTime(Date.now() + AFTER_WINDOW_MS);
    await t.action(internal.cloud.sweeps.retryPendingDeletes, {});
    expect(bucket.objects.has(key)).toBe(false);
    await expect(t.action(internal.cloud.operations.usage, { userId })).resolves.toMatchObject({
      usedBytes: 0,
    });

    expect(events()).toContainEqual(
      expect.objectContaining({ name: "cloud.job.ran", finished: 1, failed: 0, more: false }),
    );
    const logged = network.logs.join("\n");
    for (const secret of [key, input.title, "X-Amz-Signature", R2_ENV.R2_SECRET_ACCESS_KEY]) {
      expect(logged).not.toContain(secret);
    }
  });
});
