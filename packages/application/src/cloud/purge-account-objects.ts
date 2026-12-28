import type { ICloudPurgeRepository } from "@kaipu/domain/repositories";
import { accountPrefixes } from "@kaipu/domain/schemas";
import type { IStorageService } from "@kaipu/domain/services";

/** Bounded per run; see docs/features/cloud-server-cleanup.md. */
export async function purgeAccountObjects(params: {
  purge: ICloudPurgeRepository;
  storage: IStorageService;
  limit: number;
  maxAttempts: number;
  maxObjects: number;
  now: Date;
}): Promise<{ done: number; failed: number; exhausted: boolean }> {
  const jobs = await params.purge.nextPending(params.limit, params.maxAttempts, params.now);
  let done = 0;
  let failed = 0;
  let budget = params.maxObjects;
  for (const job of jobs) {
    try {
      let complete = true;
      for (const prefix of accountPrefixes(job.userId)) {
        let keys = (await params.storage.listObjectKeys(prefix)).keys;
        while (keys.length > 0) {
          for (const key of keys) {
            if (budget === 0) break;
            await params.storage.deleteObject(key);
            budget -= 1;
          }
          if (budget === 0) {
            complete = false;
            break;
          }
          keys = (await params.storage.listObjectKeys(prefix)).keys;
        }
        if (!complete) break;
      }
      if (!complete) return { done, failed, exhausted: true };
      await params.purge.markDone(job.id);
      done += 1;
    } catch (err) {
      await params.purge.markAttempt(job.id, err instanceof Error ? err.message : String(err));
      failed += 1;
    }
  }
  return { done, failed, exhausted: false };
}
