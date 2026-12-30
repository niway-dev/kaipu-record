/** The queue of deleted accounts whose objects are still in storage: `ICloudPurgeRepository`. */
import { v } from "convex/values";

import { internalMutation, internalQuery } from "../_generated/server";

export const enqueue = internalMutation({
  args: { userId: v.string() },
  returns: v.null(),
  handler: async (ctx, { userId }) => {
    await ctx.db.insert("cloudPurge", {
      userId,
      status: "pending",
      attempts: 0,
      createdAt: Date.now(),
    });
    return null;
  },
});

export const nextPending = internalQuery({
  args: { limit: v.number(), maxAttempts: v.optional(v.number()) },
  returns: v.array(
    v.object({ id: v.string(), userId: v.string(), attempts: v.number(), createdAt: v.number() }),
  ),
  handler: async (ctx, { limit, maxAttempts }) => {
    const jobs = await ctx.db
      .query("cloudPurge")
      .withIndex("by_status_attempts", (q) =>
        maxAttempts === undefined
          ? q.eq("status", "pending")
          : q.eq("status", "pending").lt("attempts", maxAttempts),
      )
      .take(limit);
    return jobs.map((job) => ({
      id: job._id,
      userId: job.userId,
      attempts: job.attempts,
      createdAt: job.createdAt,
    }));
  },
});

/**
 * Takes a pending job for one purge chain, so a second chain cannot start on it. Without `held`,
 * the first job no chain holds and that is not waiting; with it, that job again, only if the
 * caller still holds it.
 */
export const claim = internalMutation({
  args: {
    maxAttempts: v.number(),
    leaseMs: v.number(),
    held: v.optional(v.object({ id: v.string(), leasedUntil: v.number() })),
  },
  returns: v.union(
    v.object({
      id: v.string(),
      userId: v.string(),
      attempts: v.number(),
      createdAt: v.number(),
      leasedUntil: v.number(),
    }),
    v.null(),
  ),
  handler: async (ctx, { maxAttempts, leaseMs, held }) => {
    const now = Date.now();
    let job = null;
    if (held) {
      const jobId = ctx.db.normalizeId("cloudPurge", held.id);
      const current = jobId ? await ctx.db.get(jobId) : null;
      if (current?.status === "pending" && current.leasedUntil === held.leasedUntil) job = current;
    } else {
      job = await ctx.db
        .query("cloudPurge")
        .withIndex("by_status_attempts", (q) =>
          q.eq("status", "pending").lt("attempts", maxAttempts),
        )
        .filter((q) =>
          q.or(q.eq(q.field("leasedUntil"), undefined), q.lt(q.field("leasedUntil"), now)),
        )
        .first();
    }
    if (!job) return null;
    const leasedUntil = now + leaseMs;
    await ctx.db.patch(job._id, { leasedUntil });
    return {
      id: job._id,
      userId: job.userId,
      attempts: job.attempts,
      createdAt: job.createdAt,
      leasedUntil,
    };
  },
});

/** Leaves a pending job alone until `until`: no `claim` takes it before then. */
export const defer = internalMutation({
  args: { id: v.string(), until: v.number() },
  returns: v.null(),
  handler: async (ctx, { id, until }) => {
    const jobId = ctx.db.normalizeId("cloudPurge", id);
    const job = jobId ? await ctx.db.get(jobId) : null;
    if (job) await ctx.db.patch(job._id, { leasedUntil: until });
    return null;
  },
});

export const markAttempt = internalMutation({
  args: { id: v.string(), error: v.union(v.string(), v.null()) },
  returns: v.null(),
  handler: async (ctx, { id, error }) => {
    const jobId = ctx.db.normalizeId("cloudPurge", id);
    const job = jobId ? await ctx.db.get(jobId) : null;
    if (job) {
      await ctx.db.patch(job._id, {
        attempts: job.attempts + 1,
        lastError: error ?? undefined,
        leasedUntil: undefined,
      });
    }
    return null;
  },
});

export const markDone = internalMutation({
  args: { id: v.string() },
  returns: v.null(),
  handler: async (ctx, { id }) => {
    const jobId = ctx.db.normalizeId("cloudPurge", id);
    const job = jobId ? await ctx.db.get(jobId) : null;
    if (job) {
      await ctx.db.patch(job._id, { status: "done", doneAt: Date.now(), leasedUntil: undefined });
    }
    return null;
  },
});
