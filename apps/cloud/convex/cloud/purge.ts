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

export const markAttempt = internalMutation({
  args: { id: v.string(), error: v.union(v.string(), v.null()) },
  returns: v.null(),
  handler: async (ctx, { id, error }) => {
    const jobId = ctx.db.normalizeId("cloudPurge", id);
    const job = jobId ? await ctx.db.get(jobId) : null;
    if (job) {
      await ctx.db.patch(job._id, { attempts: job.attempts + 1, lastError: error ?? undefined });
    }
    return null;
  },
});

export const markDone = internalMutation({
  args: { id: v.string() },
  returns: v.null(),
  handler: async (ctx, { id }) => {
    const jobId = ctx.db.normalizeId("cloudPurge", id);
    if (jobId) await ctx.db.patch(jobId, { status: "done", doneAt: Date.now() });
    return null;
  },
});
