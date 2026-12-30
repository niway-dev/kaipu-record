/**
 * The scheduled cleanup jobs (see `crons.ts`). Each run is bounded and schedules its own
 * continuation when there is more; without a bucket each does nothing.
 */
import {
  purgeAccountObjects as purgeUseCase,
  retryPendingDeletes as retryDeletesUseCase,
  sweepExpiredReservations,
  sweepOrphanObjects as orphanUseCase,
} from "@kaipu/application";
import { accountPrefixes } from "@kaipu/domain/schemas";
import type { IStorageService } from "@kaipu/domain/services";
import type { R2Storage } from "@kaipu/infra-storage";
import { v } from "convex/values";

import { internal } from "../_generated/api";
import { internalAction } from "../_generated/server";
import { ConvexCloudAssetRepository } from "../lib/cloudAssetRepository";
import { ConvexCloudPurgeRepository } from "../lib/cloudPurgeRepository";
import { logEvent, type CloudJob } from "../lib/events";
import { getStorage, withoutRecentObjects } from "../lib/storage";

/** Rows one run of a database-driven job takes. */
export const SWEEP_LIMIT = 100;
/** A purge that keeps failing is left pending for an operator. */
export const PURGE_MAX_ATTEMPTS = 10;

type Counts = { more: boolean; [count: string]: number | boolean };

/**
 * Runs one job and logs one line. A failure is logged by its class only: a provider message can
 * carry a storage key. Invalid bucket variables are thrown, and name no value.
 */
async function runJob(job: CloudJob, run: (storage: R2Storage) => Promise<Counts>): Promise<null> {
  const storage = getStorage();
  if (!storage) {
    logEvent({ name: "cloud.job.skipped", job, reason: "storage-not-configured" });
    return null;
  }
  try {
    logEvent({ name: "cloud.job.ran", job, ...(await run(storage)) });
  } catch (err) {
    logEvent({ name: "cloud.job.failed", job, error: err instanceof Error ? err.name : "unknown" });
  }
  return null;
}

export const releaseExpiredReservations = internalAction({
  args: {},
  returns: v.null(),
  handler: (ctx): Promise<null> =>
    runJob("sweep-expired-reservations", async (storage) => {
      const result = await sweepExpiredReservations({
        assets: new ConvexCloudAssetRepository(ctx),
        storage,
        now: new Date(),
        limit: SWEEP_LIMIT,
      });
      const more = result.released === SWEEP_LIMIT;
      if (more) {
        await ctx.scheduler.runAfter(0, internal.cloud.sweeps.releaseExpiredReservations, {});
      }
      return { ...result, more };
    }),
});

export const retryPendingDeletes = internalAction({
  args: {},
  returns: v.null(),
  handler: (ctx): Promise<null> =>
    runJob("retry-pending-deletes", async (storage) => {
      const result = await retryDeletesUseCase({
        assets: new ConvexCloudAssetRepository(ctx),
        storage,
        limit: SWEEP_LIMIT,
      });
      // A full batch in which nothing succeeded would only be listed again: wait for the cron.
      const more = result.finished + result.failed === SWEEP_LIMIT && result.finished > 0;
      if (more) await ctx.scheduler.runAfter(0, internal.cloud.sweeps.retryPendingDeletes, {});
      return { ...result, more };
    }),
});

/** One account per run, and one list page under each of its prefixes. */
export const purgeAccountObjects = internalAction({
  args: {},
  returns: v.null(),
  handler: (ctx): Promise<null> =>
    runJob("purge-account-objects", async (storage) => {
      let truncated = false;
      const onePage: IStorageService = {
        ...storage,
        async listObjectKeys(prefix, cursor) {
          const page = await storage.listObjectKeys(prefix, cursor);
          truncated ||= page.nextCursor !== null;
          return { keys: page.keys, nextCursor: null };
        },
      };
      const queue = new ConvexCloudPurgeRepository(ctx, PURGE_MAX_ATTEMPTS);
      const result = await purgeUseCase({
        purge: {
          enqueue: (userId) => queue.enqueue(userId),
          nextPending: (limit) => queue.nextPending(limit),
          markAttempt: (id, error) => queue.markAttempt(id, error),
          // Objects remain past this page: the job stays pending and the next run takes it.
          markDone: async (id) => {
            if (!truncated) await queue.markDone(id);
          },
        },
        storage: onePage,
        limit: 1,
        maxAttempts: PURGE_MAX_ATTEMPTS,
      });
      const done = truncated ? 0 : result.done;
      // After a failure, wait for the cron instead of spending the attempts back to back.
      const more = result.failed === 0 && result.done > 0;
      if (more) await ctx.scheduler.runAfter(0, internal.cloud.sweeps.purgeAccountObjects, {});
      return { done, failed: result.failed, more };
    }),
});

/**
 * One account, one of its prefixes and one list page per run. The arguments are the position in
 * the walk over every account; the daily cron starts it with none.
 */
export const sweepOrphanObjects = internalAction({
  args: {
    userId: v.optional(v.string()),
    prefixIndex: v.optional(v.number()),
    cursor: v.optional(v.string()),
  },
  returns: v.null(),
  handler: (ctx, args): Promise<null> =>
    runJob("sweep-orphan-objects", async (storage) => {
      const userId: string | null =
        args.userId ?? (await ctx.runQuery(internal.cloud.assets.nextAccount, {}));
      if (userId === null) return { accounts: 0, deleted: 0, skipped: 0, more: false };
      const prefixes = accountPrefixes(userId);
      const prefixIndex = args.prefixIndex ?? 0;
      const aged = withoutRecentObjects(storage, new Date());
      let nextCursor: string | null = null;
      const onePage: IStorageService = {
        ...aged,
        async listObjectKeys(prefix) {
          if (prefix !== prefixes[prefixIndex]) return { keys: [], nextCursor: null };
          const page = await aged.listObjectKeys(prefix, args.cursor);
          nextCursor = page.nextCursor;
          return { keys: page.keys, nextCursor: null };
        },
      };
      const repository = new ConvexCloudAssetRepository(ctx);
      repository.listAccountsTouchedSince = async () => [userId];

      let result = { accounts: 1, deleted: 0, skipped: 0 };
      let failure: unknown;
      try {
        result = await orphanUseCase({
          assets: repository,
          storage: onePage,
          now: new Date(),
          since: new Date(0),
          accountLimit: 1,
        });
      } catch (err) {
        failure = err;
      }

      // A page that fails is skipped until tomorrow, so it cannot hold back the accounts after it.
      let next: { userId: string; prefixIndex: number; cursor?: string } | null = null;
      if (nextCursor !== null) {
        next = { userId, prefixIndex, cursor: nextCursor };
      } else if (prefixIndex + 1 < prefixes.length) {
        next = { userId, prefixIndex: prefixIndex + 1 };
      } else {
        const after: string | null = await ctx.runQuery(internal.cloud.assets.nextAccount, {
          after: userId,
        });
        if (after !== null) next = { userId: after, prefixIndex: 0 };
      }
      if (next) await ctx.scheduler.runAfter(0, internal.cloud.sweeps.sweepOrphanObjects, next);
      if (failure) throw failure;
      return { ...result, more: next !== null };
    }),
});
