/**
 * Who may create an account and who may sign in. One row per normalized email, with no row
 * meaning "no opinion". Every write reads through `by_email` first because Convex has no unique
 * constraint.
 */
import { ConvexError, v } from "convex/values";
import { z } from "zod";

import { components } from "./_generated/api";
import {
  internalMutation,
  internalQuery,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import { normalizeEmail } from "./lib/signupGate";

/** Most addresses one `invite` call accepts. */
export const MAX_INVITES = 50;
/** Largest pending invitation list `pending` returns. */
export const MAX_PENDING = 500;
/** Rows one session-deletion page removes. `deleteMany` is paginated, so block loops. */
const SESSION_PAGE = 100;

type InviteResult = "invited" | "already_invited" | "has_account" | "blocked";
const inviteResult = v.union(
  v.literal("invited"),
  v.literal("already_invited"),
  v.literal("has_account"),
  v.literal("blocked"),
);

const emailSchema = z.email();

const ruleForEmail = async (ctx: QueryCtx | MutationCtx, email: string) =>
  ctx.db
    .query("accessRules")
    .withIndex("by_email", (q) => q.eq("email", email))
    .first();

/** The rule for one address, normalized first: `invited`, `blocked`, or no opinion. */
export const ruleFor = internalQuery({
  args: { email: v.string() },
  returns: v.union(v.literal("invited"), v.literal("blocked"), v.null()),
  handler: async (ctx, { email }) => {
    const row = await ruleForEmail(ctx, normalizeEmail(email));
    return row ? row.kind : null;
  },
});

/**
 * Invites one to fifty addresses, idempotently. Each result is one of `invited`,
 * `already_invited`, `has_account` or `blocked`; a blocked address is never turned into an
 * invitation. Duplicate addresses collapse to one result.
 */
export const invite = internalMutation({
  args: { emails: v.array(v.string()) },
  returns: v.object({
    results: v.array(v.object({ email: v.string(), result: inviteResult })),
  }),
  handler: async (ctx, { emails }) => {
    if (emails.length < 1 || emails.length > MAX_INVITES) {
      throw new ConvexError(`emails must hold 1 to ${MAX_INVITES} addresses`);
    }
    const normalized: string[] = [];
    for (const raw of emails) {
      const email = normalizeEmail(raw);
      if (!emailSchema.safeParse(email).success) {
        throw new ConvexError("emails holds an invalid address");
      }
      if (!normalized.includes(email)) normalized.push(email);
    }
    const now = Date.now();
    const results: Array<{ email: string; result: InviteResult }> = [];
    for (const email of normalized) {
      const existing = await ruleForEmail(ctx, email);
      if (existing?.kind === "blocked") {
        results.push({ email, result: "blocked" });
        continue;
      }
      const account = (await ctx.runQuery(components.betterAuth.adapter.findOne, {
        model: "user",
        where: [{ field: "email", value: email }],
      })) as { _id: string } | null;
      if (account) {
        results.push({ email, result: "has_account" });
        continue;
      }
      if (existing) {
        results.push({ email, result: "already_invited" });
        continue;
      }
      await ctx.db.insert("accessRules", { email, kind: "invited", createdAt: now });
      results.push({ email, result: "invited" });
    }
    return { results };
  },
});

/** Deletes only an `invited` row; a `blocked` row is left alone. */
export const cancel = internalMutation({
  args: { email: v.string() },
  returns: v.object({ cancelled: v.boolean() }),
  handler: async (ctx, { email }) => {
    const row = await ruleForEmail(ctx, normalizeEmail(email));
    if (!row || row.kind !== "invited") return { cancelled: false };
    await ctx.db.delete(row._id);
    return { cancelled: true };
  },
});

async function deleteAllSessions(ctx: MutationCtx, userId: string): Promise<void> {
  let cursor: string | null = null;
  let isDone = false;
  while (!isDone) {
    const result = (await ctx.runMutation(components.betterAuth.adapter.deleteMany, {
      input: { model: "session", where: [{ field: "userId", value: userId }] },
      paginationOpts: { cursor, numItems: SESSION_PAGE },
    })) as { isDone: boolean; continueCursor: string };
    isDone = result.isDone;
    cursor = result.continueCursor;
  }
}

/**
 * Blocks an existing account: its rule becomes `blocked` (an invitation turns into a block), and
 * every session it has is deleted, page by page. An unknown account changes nothing.
 */
export const block = internalMutation({
  args: { userId: v.string() },
  returns: v.object({ found: v.boolean() }),
  handler: async (ctx, { userId }) => {
    const user = (await ctx.runQuery(components.betterAuth.adapter.findOne, {
      model: "user",
      where: [{ field: "_id", value: userId }],
    })) as { email: string } | null;
    if (!user) return { found: false };
    const email = normalizeEmail(user.email);
    const existing = await ruleForEmail(ctx, email);
    if (existing) await ctx.db.patch(existing._id, { kind: "blocked" });
    else await ctx.db.insert("accessRules", { email, kind: "blocked", createdAt: Date.now() });
    await deleteAllSessions(ctx, userId);
    return { found: true };
  },
});

/** Deletes only a `blocked` row for an existing account; an invitation is left alone. */
export const unblock = internalMutation({
  args: { userId: v.string() },
  returns: v.object({ found: v.boolean() }),
  handler: async (ctx, { userId }) => {
    const user = (await ctx.runQuery(components.betterAuth.adapter.findOne, {
      model: "user",
      where: [{ field: "_id", value: userId }],
    })) as { email: string } | null;
    if (!user) return { found: false };
    const row = await ruleForEmail(ctx, normalizeEmail(user.email));
    if (row?.kind === "blocked") await ctx.db.delete(row._id);
    return { found: true };
  },
});

/** Pending invitations, newest first, at most five hundred. */
export const pending = internalQuery({
  args: {},
  returns: v.array(v.object({ email: v.string(), invitedAt: v.number() })),
  handler: async (ctx) => {
    const rows = await ctx.db
      .query("accessRules")
      .withIndex("by_kind_created", (q) => q.eq("kind", "invited"))
      .order("desc")
      .take(MAX_PENDING);
    return rows.map((row) => ({ email: row.email, invitedAt: row.createdAt }));
  },
});
