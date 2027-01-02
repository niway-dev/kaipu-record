import { v } from "convex/values";

import { components, internal } from "./_generated/api";
import type { MutationCtx } from "./_generated/server";
import { internalMutation } from "./_generated/server";
import { logEvent } from "./lib/events";
import { forgetPerson } from "./lib/people";

/** Rows removed per table and per transaction, well under Convex's per-mutation limits. */
const BATCH = 500;

/** How long an unread notice is kept. Long enough to survive a holiday. */
const NOTICE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export const recordNotice = internalMutation({
  args: { userId: v.string(), kind: v.literal("credential-dropped") },
  returns: v.null(),
  handler: async (ctx, { userId, kind }) => {
    const now = Date.now();
    const existing = await ctx.db
      .query("accountNotices")
      .withIndex("by_user", (q) => q.eq("userId", userId).eq("kind", kind))
      .unique();
    const times = { createdAt: now, expiresAt: now + NOTICE_TTL_MS };
    if (existing) await ctx.db.patch(existing._id, times);
    else await ctx.db.insert("accountNotices", { userId, kind, ...times });
    return null;
  },
});

/** Reads the notice and deletes it in one transaction, so it is answered once. */
export const takeNotice = internalMutation({
  args: { userId: v.string(), kind: v.literal("credential-dropped") },
  returns: v.boolean(),
  handler: async (ctx, { userId, kind }) => {
    const notice = await ctx.db
      .query("accountNotices")
      .withIndex("by_user", (q) => q.eq("userId", userId).eq("kind", kind))
      .unique();
    if (!notice) return false;
    await ctx.db.delete(notice._id);
    return notice.expiresAt > Date.now();
  },
});

/** Deletes up to one batch from every table that holds this user; `more` if any batch was full. */
async function deleteBatch(ctx: MutationCtx, userId: string) {
  const batches = await Promise.all([
    ctx.db
      .query("cloudAssets")
      .withIndex("by_user_asset", (q) => q.eq("userId", userId))
      .take(BATCH),
    ctx.db
      .query("cloudRevisions")
      .withIndex("by_user_asset", (q) => q.eq("userId", userId))
      .take(BATCH),
    ctx.db
      .query("cloudStorageAccounts")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .take(BATCH),
    ctx.db
      .query("subscriptions")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .take(BATCH),
    ctx.db
      .query("subscriptionEvents")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .take(BATCH),
    ctx.db
      .query("workspaceDirectoryEntries")
      .withIndex("by_user_workspace", (q) => q.eq("userId", userId))
      .take(BATCH),
    ctx.db
      .query("accountNotices")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .take(BATCH),
    ctx.db
      .query("accountDeletions")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .take(BATCH),
  ]);
  const rows = batches.flat();
  for (const row of rows) await ctx.db.delete(row._id);
  return { rows: rows.length, more: batches.some((batch) => batch.length === BATCH) };
}

export const deleteRows = internalMutation({
  args: { userId: v.string() },
  returns: v.null(),
  handler: async (ctx, { userId }) => {
    const { more } = await deleteBatch(ctx, userId);
    if (more) await ctx.scheduler.runAfter(0, internal.users.deleteRows, { userId });
    return null;
  },
});

/**
 * Runs inside the transaction that deletes the Better Auth user. Removes the app rows and queues
 * the storage sweep: the objects can only be found by the user id, which is all the job keeps.
 */
export async function deleteUserData(
  ctx: MutationCtx,
  userId: string,
  email: string,
): Promise<void> {
  const { rows, more } = await deleteBatch(ctx, userId);
  // These live in the Admin Kit component, which has no foreign keys: see features/ops-panel.md.
  await forgetPerson(ctx, userId);
  await ctx.runMutation(components.adminKit.store.write, {
    op: "deleteWhere",
    model: "featureGrant",
    where: [{ field: "userId", value: userId }],
  });
  await ctx.runMutation(components.adminKit.store.write, {
    op: "deleteWhere",
    model: "peopleInvitation",
    where: [{ field: "email", value: email }],
  });
  if (more) await ctx.scheduler.runAfter(0, internal.users.deleteRows, { userId });
  await ctx.db.insert("cloudPurge", {
    userId,
    status: "pending",
    attempts: 0,
    createdAt: Date.now(),
  });
  logEvent({ name: "user.deleted", userId, rows });
}
