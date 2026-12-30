/**
 * Workspace directory rows. Each write is one mutation, so the cap and the `seenOn` merge are
 * exact. Every function takes the owner's id and reads only that owner's rows.
 */
import { DIRECTORY_MAX_ENTRIES, mergeSeenOn } from "@kaipu/domain/schemas";
import { v } from "convex/values";

import type { Doc } from "./_generated/dataModel";
import { internalMutation, internalQuery, type QueryCtx } from "./_generated/server";
import schema, { directoryConnection } from "./schema";

const { userId: _owner, ...entryFields } = schema.tables.workspaceDirectoryEntries.validator.fields;
export const directoryRow = v.object(entryFields);

function toRow({ _id, _creationTime, userId: _userId, ...row }: Doc<"workspaceDirectoryEntries">) {
  return row;
}

const rowOf = (ctx: QueryCtx, userId: string, workspaceId: string) =>
  ctx.db
    .query("workspaceDirectoryEntries")
    .withIndex("by_user_workspace", (q) => q.eq("userId", userId).eq("workspaceId", workspaceId))
    .unique();

const entry = { userId: v.string(), workspaceId: v.string() };
const seenOn = v.object({ installationId: v.string(), label: v.string() });

export const list = internalQuery({
  args: { userId: v.string() },
  returns: v.array(directoryRow),
  handler: async (ctx, { userId }) => {
    const docs = await ctx.db
      .query("workspaceDirectoryEntries")
      .withIndex("by_user_workspace", (q) => q.eq("userId", userId))
      .collect();
    return docs.sort((a, b) => a.publishedAt - b.publishedAt).map(toRow);
  },
});

/** Creates or replaces one entry; `null` when the account already keeps as many as it may. */
export const upsert = internalMutation({
  args: {
    ...entry,
    name: v.string(),
    color: v.string(),
    initials: v.string(),
    connection: directoryConnection,
    seenOn: v.optional(seenOn),
  },
  returns: v.union(directoryRow, v.null()),
  handler: async (ctx, { userId, workspaceId, seenOn: seen, ...fields }) => {
    const now = new Date();
    const existing = await rowOf(ctx, userId, workspaceId);
    if (!existing) {
      const kept = await ctx.db
        .query("workspaceDirectoryEntries")
        .withIndex("by_user_workspace", (q) => q.eq("userId", userId))
        .take(DIRECTORY_MAX_ENTRIES);
      if (kept.length >= DIRECTORY_MAX_ENTRIES) return null;
    }
    const lines = existing?.seenOn ?? [];
    const next = {
      ...fields,
      seenOn: seen ? mergeSeenOn(lines, seen, now) : lines,
      updatedAt: now.getTime(),
    };
    if (existing) await ctx.db.patch(existing._id, next);
    else {
      await ctx.db.insert("workspaceDirectoryEntries", {
        userId,
        workspaceId,
        publishedAt: now.getTime(),
        ...next,
      });
    }
    return toRow((await rowOf(ctx, userId, workspaceId))!);
  },
});

/** Changes the given fields of an entry; `null` when there is none. */
export const update = internalMutation({
  args: {
    ...entry,
    name: v.optional(v.string()),
    color: v.optional(v.string()),
    initials: v.optional(v.string()),
    connection: v.optional(directoryConnection),
    seenOn: v.optional(seenOn),
  },
  returns: v.union(directoryRow, v.null()),
  handler: async (ctx, { userId, workspaceId, seenOn: seen, ...fields }) => {
    const existing = await rowOf(ctx, userId, workspaceId);
    if (!existing) return null;
    const now = new Date();
    await ctx.db.patch(existing._id, {
      ...fields,
      ...(seen ? { seenOn: mergeSeenOn(existing.seenOn, seen, now) } : {}),
      updatedAt: now.getTime(),
    });
    return toRow((await rowOf(ctx, userId, workspaceId))!);
  },
});

export const remove = internalMutation({
  args: entry,
  returns: v.null(),
  handler: async (ctx, { userId, workspaceId }) => {
    const existing = await rowOf(ctx, userId, workspaceId);
    if (existing) await ctx.db.delete(existing._id);
    return null;
  },
});

export const removeSeenOn = internalMutation({
  args: { ...entry, installationId: v.string() },
  returns: v.union(directoryRow, v.null()),
  handler: async (ctx, { userId, workspaceId, installationId }) => {
    const existing = await rowOf(ctx, userId, workspaceId);
    if (!existing) return null;
    await ctx.db.patch(existing._id, {
      seenOn: existing.seenOn.filter((line) => line.installationId !== installationId),
      updatedAt: Date.now(),
    });
    return toRow((await rowOf(ctx, userId, workspaceId))!);
  },
});
