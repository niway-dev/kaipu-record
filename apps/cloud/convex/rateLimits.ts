import { v } from "convex/values";

import { internalMutation } from "./_generated/server";

/**
 * Takes one unit from every bucket, or none: a request counts against all of its keys (address,
 * email, account) only when all of them have room. Fixed windows.
 */
export const consume = internalMutation({
  args: { keys: v.array(v.string()), windowMs: v.number(), max: v.number() },
  returns: v.object({ ok: v.boolean(), retryAfterMs: v.number() }),
  handler: async (ctx, { keys, windowMs, max }) => {
    const now = Date.now();
    const rows = await Promise.all(
      keys.map((key) =>
        ctx.db
          .query("rateLimits")
          .withIndex("by_key", (q) => q.eq("key", key))
          .unique(),
      ),
    );
    const full = rows.filter((row) => row && row.expiresAt > now && row.count >= max);
    if (full.length > 0) {
      return { ok: false, retryAfterMs: Math.max(...full.map((row) => row!.expiresAt - now)) };
    }
    for (const [index, key] of keys.entries()) {
      const row = rows[index];
      if (!row) await ctx.db.insert("rateLimits", { key, count: 1, expiresAt: now + windowMs });
      else if (row.expiresAt <= now) {
        await ctx.db.patch(row._id, { count: 1, expiresAt: now + windowMs });
      } else await ctx.db.patch(row._id, { count: row.count + 1 });
    }
    return { ok: true, retryAfterMs: 0 };
  },
});
