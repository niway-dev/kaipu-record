/** `ICloudPurgeRepository` for an action, over `cloud/purge.ts`. */
import type { ICloudPurgeRepository, PurgeJob } from "@kaipu/domain/repositories";

import { internal } from "../_generated/api";
import type { RunCtx } from "./cloudAssetRepository";

export class ConvexCloudPurgeRepository implements ICloudPurgeRepository {
  /**
   * With `maxAttempts`, jobs that used up their attempts are left out of `nextPending`: they
   * stay pending for an operator, and do not take a place in the next batch.
   */
  constructor(
    private ctx: RunCtx,
    private maxAttempts?: number,
  ) {}

  async enqueue(userId: string): Promise<void> {
    await this.ctx.runMutation(internal.cloud.purge.enqueue, { userId });
  }

  async nextPending(limit: number): Promise<PurgeJob[]> {
    const jobs = await this.ctx.runQuery(internal.cloud.purge.nextPending, {
      limit,
      maxAttempts: this.maxAttempts,
    });
    return jobs.map((job) => ({ ...job, createdAt: new Date(job.createdAt) }));
  }

  /** One job, leased to the caller: see `claim` in `cloud/purge.ts`. */
  async claim(
    leaseMs: number,
    held?: { id: string; leasedUntil: number },
  ): Promise<(PurgeJob & { leasedUntil: number }) | null> {
    const job = await this.ctx.runMutation(internal.cloud.purge.claim, {
      maxAttempts: this.maxAttempts ?? Number.MAX_SAFE_INTEGER,
      leaseMs,
      held,
    });
    return job ? { ...job, createdAt: new Date(job.createdAt) } : null;
  }

  async defer(id: string, until: Date): Promise<void> {
    await this.ctx.runMutation(internal.cloud.purge.defer, { id, until: until.getTime() });
  }

  async markAttempt(id: string, error: string | null): Promise<void> {
    await this.ctx.runMutation(internal.cloud.purge.markAttempt, { id, error });
  }

  async markDone(id: string): Promise<void> {
    await this.ctx.runMutation(internal.cloud.purge.markDone, { id });
  }
}
