/**
 * Account deletion with a grace period: asking deactivates the account and signs it out, restoring
 * cancels, and an hourly job deletes what is due. Why: features/account-deletion.md.
 */
import { ACCOUNT_DELETION_GRACE_MS } from "@kaipu/domain/constants";
import { v } from "convex/values";

import { components, internal } from "./_generated/api";
import { internalAction, internalMutation, internalQuery } from "./_generated/server";
import { createAuth } from "./auth";
import { sendAccountEmail } from "./lib/email";
import { getEnv } from "./lib/env";
import { logEvent } from "./lib/events";
import { normalizeEmail } from "./lib/signupGate";

/** Accounts one run deletes. The next hour takes the rest. */
export const FINALIZE_LIMIT = 10;

const locale = v.union(v.literal("en"), v.literal("es"));
const pending = v.object({ requestedAt: v.number(), scheduledAt: v.number() });

export const find = internalQuery({
  args: { userId: v.string() },
  returns: v.union(pending, v.null()),
  handler: async (ctx, { userId }) => {
    const row = await ctx.db
      .query("accountDeletions")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .first();
    return row ? { requestedAt: row.requestedAt, scheduledAt: row.scheduledAt } : null;
  },
});

/** Idempotent: a second request keeps the first date, and `created` is false. */
export const schedule = internalMutation({
  args: { userId: v.string(), locale },
  returns: v.object({ requestedAt: v.number(), scheduledAt: v.number(), created: v.boolean() }),
  handler: async (ctx, { userId, locale }) => {
    const row = await ctx.db
      .query("accountDeletions")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .first();
    if (row) {
      return { requestedAt: row.requestedAt, scheduledAt: row.scheduledAt, created: false };
    }
    const requestedAt = Date.now();
    const scheduledAt = requestedAt + ACCOUNT_DELETION_GRACE_MS;
    await ctx.db.insert("accountDeletions", { userId, requestedAt, scheduledAt, locale });
    logEvent({ name: "account.deletion.scheduled", userId });
    return { requestedAt, scheduledAt, created: true };
  },
});

export const cancel = internalMutation({
  args: { userId: v.string() },
  returns: v.null(),
  handler: async (ctx, { userId }) => {
    const row = await ctx.db
      .query("accountDeletions")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .first();
    if (row) {
      await ctx.db.delete(row._id);
      logEvent({ name: "account.deletion.restored", userId });
    }
    return null;
  },
});

/** Moves an account that failed to the back of the due list, so it cannot hold the others back. */
export const requeue = internalMutation({
  args: { userId: v.string() },
  returns: v.null(),
  handler: async (ctx, { userId }) => {
    const row = await ctx.db
      .query("accountDeletions")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .first();
    // Due rows only: a restore and a new request in between start a new grace period.
    const now = Date.now();
    if (row && row.scheduledAt <= now) await ctx.db.patch(row._id, { scheduledAt: now });
    return null;
  },
});

export const listDue = internalQuery({
  args: {},
  returns: v.array(v.string()),
  handler: async (ctx) => {
    const rows = await ctx.db
      .query("accountDeletions")
      .withIndex("by_scheduled", (q) => q.lte("scheduledAt", Date.now()))
      .take(FINALIZE_LIMIT);
    return rows.map((row) => row.userId);
  },
});

/**
 * Deletes one due account, in one transaction. It re-reads the schedule, so a restore that landed
 * first wins. Returns where to send the last email, or null when there was nothing to delete.
 */
export const finalize = internalMutation({
  args: { userId: v.string() },
  returns: v.union(v.object({ email: v.string(), locale }), v.null()),
  handler: async (ctx, { userId }) => {
    const row = await ctx.db
      .query("accountDeletions")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .first();
    if (!row || row.scheduledAt > Date.now()) return null;

    const user = (await ctx.runQuery(components.betterAuth.adapter.findOne, {
      model: "user",
      where: [{ field: "_id", value: userId }],
    })) as { email: string } | null;
    if (!user) {
      await ctx.db.delete(row._id);
      return null;
    }
    const email = normalizeEmail(user.email);
    const rule = await ctx.db
      .query("accessRules")
      .withIndex("by_email", (q) => q.eq("email", email))
      .first();
    const blocked = rule?.kind === "blocked" ? rule : null;

    // The delete trigger in auth.ts removes the app rows, this one too, and queues the purge.
    const auth = await createAuth(ctx).$context;
    await auth.internalAdapter.deleteUser(userId);

    // The trigger forgets the email's rule. A block must outlive an account that deletes itself.
    if (blocked) {
      const { kind, reason, createdAt } = blocked;
      await ctx.db.insert("accessRules", { email, kind, reason, createdAt });
    }
    return { email: user.email, locale: row.locale };
  },
});

/** An operator's delete: at once, with no grace period and no email. Safe to repeat. */
export const deleteNow = internalMutation({
  args: { userId: v.string() },
  returns: v.null(),
  handler: async (ctx, { userId }) => {
    const user = await ctx.runQuery(components.betterAuth.adapter.findOne, {
      model: "user",
      where: [{ field: "_id", value: userId }],
    });
    if (!user) return null;
    const auth = await createAuth(ctx).$context;
    await auth.internalAdapter.deleteUser(userId);
    return null;
  },
});

export const finalizeDue = internalAction({
  args: {},
  returns: v.null(),
  handler: async (ctx): Promise<null> => {
    const due: string[] = await ctx.runQuery(internal.accountDeletion.listDue, {});
    for (const userId of due) {
      try {
        const deleted: { email: string; locale: "en" | "es" } | null = await ctx.runMutation(
          internal.accountDeletion.finalize,
          { userId },
        );
        if (deleted) {
          await sendAccountEmail(getEnv(), { id: userId, email: deleted.email }, deleted.locale, {
            template: "account-deleted",
          });
        }
      } catch (err) {
        // A later run retries it, after the accounts that have been waiting.
        await ctx.runMutation(internal.accountDeletion.requeue, { userId }).catch(() => undefined);
        logEvent({
          name: "account.deletion.failed",
          userId,
          error: err instanceof Error ? err.name : "unknown",
        });
      }
    }
    return null;
  },
});
