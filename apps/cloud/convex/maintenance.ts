import { v } from "convex/values";

import { components, internal } from "./_generated/api";
import { internalMutation } from "./_generated/server";

const BATCH = 200;

/** Deletes expired rate-limit windows, account notices and Better Auth verification rows. */
export const pruneExpired = internalMutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    const now = Date.now();
    let more = false;
    for (const table of ["rateLimits", "accountNotices"] as const) {
      const rows = await ctx.db
        .query(table)
        .withIndex("by_expires", (q) => q.lt("expiresAt", now))
        .take(BATCH);
      for (const row of rows) await ctx.db.delete(row._id);
      more ||= rows.length === BATCH;
    }
    const verifications = (await ctx.runMutation(components.betterAuth.adapter.deleteMany, {
      input: {
        model: "verification",
        where: [{ field: "expiresAt", operator: "lt", value: now }],
      },
      paginationOpts: { cursor: null, numItems: BATCH },
    })) as { isDone: boolean };
    if (more || !verifications.isDone) {
      await ctx.scheduler.runAfter(0, internal.maintenance.pruneExpired, {});
    }
    return null;
  },
});
