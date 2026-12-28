import {
  purgeAccountObjects,
  retryPendingDeletes,
  sweepExpiredReservations,
  sweepOrphanObjects,
} from "@kaipu/application";
import type { ICloudAssetRepository, ICloudPurgeRepository } from "@kaipu/domain/repositories";
import type { IStorageService } from "@kaipu/domain/services";
import { logEvent } from "../lib/events";

/** Bounded per run; see docs/features/cloud-server-cleanup.md. */
export const SWEEP_BATCH = 100;
export const RETRY_DELETES_BATCH = 100;
export const PURGE_BATCH = 5;
export const PURGE_MAX_ATTEMPTS = 5;
export const PURGE_MAX_OBJECTS = 1000;
export const ORPHAN_ACCOUNT_BATCH = 10;
export const ORPHAN_PAGE_BATCH = 100;
export const ORPHAN_DELETE_BATCH = 100;
export const ORPHAN_LOOKBACK_MS = 24 * 60 * 60 * 1000;

export interface ScheduledJobDeps {
  assets: ICloudAssetRepository;
  purge: ICloudPurgeRepository;
  storage: IStorageService | null;
  now: Date;
}

function sanitizedErrorName(err: unknown): string {
  const name = err instanceof Error ? err.name : "";
  return /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(name) ? name : "unknown";
}

/** Runs every job in isolation, logs counts only and throws after the summary if any failed. */
export async function runScheduledJobs(deps: ScheduledJobDeps): Promise<void> {
  const { assets, purge, storage, now } = deps;
  const summary = {
    released: 0,
    deletedObjects: 0,
    finishedDeletes: 0,
    failedDeletes: 0,
    purged: 0,
    purgeFailed: 0,
    purgeExhausted: false,
  };
  const failed: string[] = [];

  const run = async (job: string, fn: (storage: IStorageService) => Promise<void>) => {
    try {
      if (!storage) throw new Error("Cloud storage is not configured");
      await fn(storage);
    } catch (err) {
      failed.push(job);
      logEvent({ name: "cloud.sweep.failed", job, error: sanitizedErrorName(err) });
    }
  };

  await run("sweep-expired-reservations", async (s) => {
    const r = await sweepExpiredReservations({ assets, storage: s, now, limit: SWEEP_BATCH });
    summary.released = r.released;
    summary.deletedObjects = r.deletedObjects;
  });

  await run("retry-pending-deletes", async (s) => {
    const r = await retryPendingDeletes({
      assets,
      storage: s,
      limit: RETRY_DELETES_BATCH,
      now,
    });
    summary.finishedDeletes = r.finished;
    summary.failedDeletes = r.failed;
  });

  await run("purge-account-objects", async (s) => {
    const r = await purgeAccountObjects({
      purge,
      storage: s,
      limit: PURGE_BATCH,
      maxAttempts: PURGE_MAX_ATTEMPTS,
      maxObjects: PURGE_MAX_OBJECTS,
      now,
    });
    summary.purged = r.done;
    summary.purgeFailed = r.failed;
    summary.purgeExhausted = r.exhausted;
  });

  await run("sweep-orphan-objects", async (s) => {
    const r = await sweepOrphanObjects({
      assets,
      storage: s,
      now,
      since: new Date(now.getTime() - ORPHAN_LOOKBACK_MS),
      accountLimit: ORPHAN_ACCOUNT_BATCH,
      pageLimit: ORPHAN_PAGE_BATCH,
      deleteLimit: ORPHAN_DELETE_BATCH,
    });
    logEvent({ name: "cloud.sweep.orphans", ...r });
  });

  logEvent({ name: "cloud.sweep", ...summary });
  if (failed.length > 0) {
    throw new Error(`Scheduled cloud cleanup failed: ${failed.join(", ")}`);
  }
}
