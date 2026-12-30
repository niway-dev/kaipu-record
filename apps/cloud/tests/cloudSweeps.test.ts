/** The scheduled cleanup jobs: bounds, continuations, and what they leave alone. */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { internal } from "../convex/_generated/api";
import crons from "../convex/crons";
import { ConvexCloudAssetRepository } from "../convex/lib/cloudAssetRepository";
import { bucket, R2_ENV, stubBucket } from "./cloudBucket";
import { deployment, events, network, setupTestDeployment, type Deployment } from "./helpers";

setupTestDeployment(R2_ENV);
beforeEach(() => {
  stubBucket();
  vi.useFakeTimers({ now: new Date("2026-11-01T12:00:00Z") });
});

const HOUR = 3_600_000;
const SHA = "47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=";
const JOBS = [
  internal.cloud.sweeps.releaseExpiredReservations,
  internal.cloud.sweeps.retryPendingDeletes,
  internal.cloud.sweeps.purgeAccountObjects,
  internal.cloud.sweeps.sweepOrphanObjects,
] as const;

const drain = (t: Deployment) => t.finishAllScheduledFunctions(vi.runAllTimers);
const ran = () => events().filter((event) => event.name === "cloud.job.ran");
const scheduled = (t: Deployment) =>
  t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());

async function revisions(
  t: Deployment,
  userId: string,
  count: number,
  status: "reserved" | "ready" | "deleting" | "expired",
  ticketExpiresAt = Date.now() - 4 * HOUR,
): Promise<string[]> {
  return t.run(async (ctx) => {
    const keys = [];
    for (let i = 0; i < count; i += 1) {
      const revisionId = crypto.randomUUID();
      const storageKey = `videos/${userId}/asset/${revisionId}.mp4`;
      keys.push(storageKey);
      await ctx.db.insert("cloudRevisions", {
        revisionId,
        userId,
        assetId: "asset",
        intentKey: crypto.randomUUID(),
        status,
        storageKey,
        contentType: "video/mp4",
        sizeBytes: 1,
        thumbnailBytes: 0,
        contentSha256: SHA,
        reservedBytes: 1,
        ticketExpiresAt,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      });
    }
    return keys;
  });
}

const storageAccount = (t: Deployment, userId: string) =>
  t.run((ctx) =>
    ctx.db.insert("cloudStorageAccounts", {
      userId,
      usedBytes: 0,
      reservedBytes: 0,
      pendingUploads: 0,
      updatedAt: Date.now(),
    }),
  );

const statuses = (t: Deployment) =>
  t.run(async (ctx) => (await ctx.db.query("cloudRevisions").collect()).map((r) => r.status));

/** By default the account was deleted long enough ago that no upload link can still write. */
const purgeJob = (t: Deployment, userId: string, attempts = 0, createdAt = Date.now() - 4 * HOUR) =>
  t.run((ctx) => ctx.db.insert("cloudPurge", { userId, status: "pending", attempts, createdAt }));

const purgeJobs = (t: Deployment) => t.run((ctx) => ctx.db.query("cloudPurge").collect());

describe("schedule", () => {
  it("registers the four jobs at their intervals", () => {
    const schedule = Object.fromEntries(
      Object.entries(crons.crons).map(([name, job]) => [name, job.schedule]),
    );

    expect(schedule).toMatchObject({
      "release expired reservations": { type: "interval", minutes: 15 },
      "retry pending deletes": { type: "interval", minutes: 15 },
      "purge deleted accounts": { type: "interval", hours: 1 },
      "remove orphan objects": { type: "interval", hours: 24 },
    });
  });
});

describe("without a bucket", () => {
  it("every job does nothing and says so", async () => {
    for (const name of Object.keys(R2_ENV)) vi.stubEnv(name, "");
    const t = deployment();
    await revisions(t, "u1", 1, "reserved");
    await storageAccount(t, "u1");
    await purgeJob(t, "gone");

    for (const job of JOBS) await t.action(job, {});

    expect(events().filter((e) => e.name === "cloud.job.skipped")).toHaveLength(4);
    expect(await statuses(t)).toEqual(["reserved"]);
    expect(await purgeJobs(t)).toMatchObject([{ status: "pending", attempts: 0 }]);
    expect(await scheduled(t)).toEqual([]);
  });

  it("fails, naming the variables, when only some are set", async () => {
    vi.stubEnv("R2_BUCKET", "");
    vi.stubEnv("R2_SECRET_ACCESS_KEY", "");
    const t = deployment();

    await expect(t.action(JOBS[0], {})).rejects.toThrow(
      /R2_BUCKET: required.*R2_SECRET_ACCESS_KEY: required/,
    );
  });
});

describe("expired reservations", () => {
  it("releases more than one batch by scheduling its own continuation", async () => {
    const t = deployment();
    const [first] = await revisions(t, "u1", 150, "reserved");
    bucket.put(first!);

    await t.action(internal.cloud.sweeps.releaseExpiredReservations, {});
    expect((await statuses(t)).filter((s) => s === "expired")).toHaveLength(100);
    await drain(t);

    expect((await statuses(t)).filter((s) => s === "expired")).toHaveLength(150);
    expect(bucket.objects.size).toBe(0);
    expect(ran()).toMatchObject([
      { released: 100, more: true },
      { released: 50, more: false },
    ]);
  });
});

describe("pending deletes", () => {
  it("continues past one batch", async () => {
    const t = deployment();
    await revisions(t, "u1", 120, "deleting");

    await t.action(internal.cloud.sweeps.retryPendingDeletes, {});
    await drain(t);

    expect(new Set(await statuses(t))).toEqual(new Set(["deleted"]));
  });

  it("waits for the next run when a whole batch fails", async () => {
    const t = deployment();
    await revisions(t, "u1", 100, "deleting");
    bucket.failDeletes = true;

    await t.action(internal.cloud.sweeps.retryPendingDeletes, {});

    expect(ran()).toMatchObject([{ finished: 0, failed: 100, more: false }]);
    expect(await scheduled(t)).toEqual([]);
  });
});

describe("deleted accounts", () => {
  it("keeps a job pending while objects remain past one list page", async () => {
    const t = deployment();
    bucket.pageSize = 2;
    for (const n of [1, 2, 3, 4, 5]) bucket.put(`videos/gone/a/${n}.mp4`);
    bucket.put("img/gone/b/1.png");
    bucket.put("videos/other/a/1.mp4");
    await purgeJob(t, "gone");

    await t.action(internal.cloud.sweeps.purgeAccountObjects, {});
    expect(await purgeJobs(t)).toMatchObject([{ status: "pending", attempts: 0 }]);
    await drain(t);

    expect(await purgeJobs(t)).toMatchObject([{ status: "done" }]);
    expect([...bucket.objects.keys()]).toEqual(["videos/other/a/1.mp4"]);
  });

  it("counts a failed attempt and does not retry at once", async () => {
    const t = deployment();
    bucket.put("videos/gone/a/1.mp4");
    bucket.failDeletes = true;
    await purgeJob(t, "gone");

    await t.action(internal.cloud.sweeps.purgeAccountObjects, {});

    expect(await purgeJobs(t)).toMatchObject([{ status: "pending", attempts: 1 }]);
    expect(await scheduled(t)).toEqual([]);
  });

  it("deletes a bounded number of objects in one run", async () => {
    const t = deployment();
    for (let n = 0; n < 80; n += 1) {
      bucket.put(`videos/gone/a/${n}.mp4`);
      bucket.put(`img/gone/b/${n}.png`);
    }
    await purgeJob(t, "gone");

    await t.action(internal.cloud.sweeps.purgeAccountObjects, {});
    expect(bucket.objects.size).toBe(60);
    await drain(t);

    expect(bucket.objects.size).toBe(0);
    expect(await purgeJobs(t)).toMatchObject([{ status: "done" }]);
  });

  it("does not start a second chain on a job whose chain is still running", async () => {
    const t = deployment();
    bucket.pageSize = 2;
    for (const n of [1, 2, 3, 4, 5]) bucket.put(`videos/gone/a/${n}.mp4`);
    await purgeJob(t, "gone");

    await t.action(internal.cloud.sweeps.purgeAccountObjects, {});
    await t.action(internal.cloud.sweeps.purgeAccountObjects, {}); // the cron, mid-chain

    expect(bucket.objects.size).toBe(3);
    expect(await scheduled(t)).toHaveLength(1);
    await drain(t);
    expect(await purgeJobs(t)).toMatchObject([{ status: "done" }]);
  });

  it("takes over a job whose lease ran out, and the old chain then does nothing", async () => {
    const t = deployment();
    bucket.put("videos/gone/a/1.mp4");
    const id = await purgeJob(t, "gone");
    const leasedUntil = Date.now() - 1;
    await t.run((ctx) => ctx.db.patch(id, { leasedUntil }));

    await t.action(internal.cloud.sweeps.purgeAccountObjects, {
      held: { id, leasedUntil: leasedUntil - 1 },
    });
    expect(bucket.objects.size).toBe(1);
    await t.action(internal.cloud.sweeps.purgeAccountObjects, {});

    expect(bucket.objects.size).toBe(0);
  });

  it("stays pending while an upload link can still write, then removes a late upload", async () => {
    const t = deployment();
    const closesAt = Date.now() + 3 * HOUR + 5 * 60_000;
    bucket.put("videos/gone/a/1.mp4");
    await purgeJob(t, "gone", 0, Date.now());
    await purgeJob(t, "also-gone", 0, Date.now());

    await t.action(internal.cloud.sweeps.purgeAccountObjects, {});
    await drain(t); // ends: a waiting job is not taken again by the same chain

    expect(bucket.objects.size).toBe(0);
    expect(await purgeJobs(t)).toMatchObject([
      { status: "pending", attempts: 0 },
      { status: "pending", attempts: 0 },
    ]);

    bucket.put("videos/gone/a/late.mp4");
    vi.setSystemTime(closesAt - 60_000);
    await t.action(internal.cloud.sweeps.purgeAccountObjects, {});
    expect(await purgeJobs(t)).toMatchObject([{ status: "pending" }, { status: "pending" }]);

    vi.setSystemTime(closesAt + 60_000);
    await t.action(internal.cloud.sweeps.purgeAccountObjects, {});
    await drain(t);

    expect(bucket.objects.size).toBe(0);
    expect(await purgeJobs(t)).toMatchObject([{ status: "done" }, { status: "done" }]);
  });

  it("ignores marking a job that no longer exists", async () => {
    const t = deployment();
    const id = await purgeJob(t, "gone");
    await t.run((ctx) => ctx.db.delete(id));

    await expect(t.mutation(internal.cloud.purge.markDone, { id })).resolves.toBeNull();
  });

  it("is not held back by jobs that used up their attempts", async () => {
    const t = deployment();
    await purgeJob(t, "stuck", 10);
    await purgeJob(t, "gone");

    await t.action(internal.cloud.sweeps.purgeAccountObjects, {});
    await drain(t);

    expect(await purgeJobs(t)).toMatchObject([
      { userId: "stuck", status: "pending" },
      { userId: "gone", status: "done" },
    ]);
  });
});

describe("orphan objects", () => {
  const settled = () => new Date(Date.now() - 4 * HOUR);
  /** Older than the grace, not older than the grace plus the ticket. */
  const recent = () => new Date(Date.now() - 3 * HOUR - 4 * 60_000);

  it("walks every account and page, deleting only old objects nothing names", async () => {
    const t = deployment();
    bucket.pageSize = 1;
    const kept: string[] = [];
    const orphans: string[] = [];
    for (const userId of ["u1", "u2"]) {
      await storageAccount(t, userId);
      const [live] = await revisions(t, userId, 1, "ready");
      const young = `videos/${userId}/asset/young.mp4`;
      const legacy = `videos/${userId}/legacy.mp4`;
      for (const key of [live!, young, legacy]) {
        bucket.put(key, { lastModified: key === young ? recent() : settled() });
        kept.push(key);
      }
      for (const key of [`videos/${userId}/asset/orphan.mp4`, `img/${userId}/asset/orphan.png`]) {
        bucket.put(key, { lastModified: settled() });
        orphans.push(key);
      }
    }

    await t.action(internal.cloud.sweeps.sweepOrphanObjects, {});
    await drain(t);

    expect([...bucket.objects.keys()].sort()).toEqual(kept.sort());
    expect(ran().reduce((sum, e) => sum + (e as unknown as { deleted: number }).deleted, 0)).toBe(
      orphans.length,
    );
    expect(network.logs.join("\n")).not.toContain("videos/");
  });

  it("keeps a thumbnail that a live revision names", async () => {
    const t = deployment();
    await storageAccount(t, "u1");
    const [live] = await revisions(t, "u1", 1, "ready");
    const thumbnail = live!.replace(".mp4", ".thumb.jpg");
    await t.run(async (ctx) => {
      const row = await ctx.db.query("cloudRevisions").first();
      await ctx.db.patch(row!._id, { thumbnailKey: thumbnail });
    });
    bucket.put(live!, { lastModified: settled() });
    bucket.put(thumbnail, { lastModified: settled() });

    await t.action(internal.cloud.sweeps.sweepOrphanObjects, {});
    await drain(t);

    expect(bucket.objects.size).toBe(2);
  });

  it("skips past a page whose lookup fails, instead of running it again", async () => {
    const t = deployment();
    bucket.pageSize = 1;
    await storageAccount(t, "u1");
    for (const name of ["a", "b", "c"]) {
      bucket.put(`videos/u1/asset/${name}.mp4`, { lastModified: settled() });
    }
    const lookup = vi
      .spyOn(ConvexCloudAssetRepository.prototype, "findRevisionsByStorageKeys")
      .mockRejectedValueOnce(new Error("lookup failed"));

    await t.action(internal.cloud.sweeps.sweepOrphanObjects, {});
    await drain(t);

    // One lookup per page: the failed page keeps its object until the next walk.
    expect(lookup).toHaveBeenCalledTimes(3);
    expect([...bucket.objects.keys()]).toEqual(["videos/u1/asset/a.mp4"]);
    lookup.mockRestore();
  });

  it("ends the walk when every lookup fails", async () => {
    const t = deployment();
    bucket.pageSize = 1;
    await storageAccount(t, "u1");
    for (const name of ["a", "b"]) {
      bucket.put(`videos/u1/asset/${name}.mp4`, { lastModified: settled() });
    }
    const lookup = vi
      .spyOn(ConvexCloudAssetRepository.prototype, "findRevisionsByStorageKeys")
      .mockRejectedValue(new Error("lookup failed"));

    await t.action(internal.cloud.sweeps.sweepOrphanObjects, {});
    await drain(t);

    expect(lookup).toHaveBeenCalledTimes(2);
    expect(bucket.objects.size).toBe(2);
    lookup.mockRestore();
  });

  it("moves on to the next account when a listing fails", async () => {
    const t = deployment();
    await storageAccount(t, "u1");
    await storageAccount(t, "u2");
    bucket.failLists.add("videos/u1/");
    bucket.put("videos/u2/asset/orphan.mp4", { lastModified: settled() });

    await t.action(internal.cloud.sweeps.sweepOrphanObjects, {});
    await drain(t);

    expect(bucket.objects.size).toBe(0);
    expect(events()).toContainEqual(
      expect.objectContaining({ name: "cloud.job.failed", error: "Error" }),
    );
    expect(network.logs.join("\n")).not.toContain("videos/u1");
  });
});
