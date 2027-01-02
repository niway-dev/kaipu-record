/**
 * Who may not sign in, and who may sign up. A row here blocks an address; invitations live in the
 * Admin Kit component and are read through lib/people.ts. One row per normalized email: every
 * write reads by_email first because Convex has no unique constraint.
 */
import { ConvexError, v } from "convex/values";
import { z } from "zod";

import { components, internal } from "./_generated/api";
import {
  internalMutation,
  internalQuery,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import { inviteByCommand, isInvited } from "./lib/people";
import { MAX_INVITES, normalizeEmail, type AccessRuleKind } from "./lib/signupGate";

const SESSION_PAGE = 100;
/** Each invitation is a few component calls, so a batch stays well inside one transaction. */
const MOVE_BATCH = 100;

type InviteResult = "invited" | "already_invited" | "has_account" | "blocked";
const inviteResult = v.union(
  v.literal("invited"),
  v.literal("already_invited"),
  v.literal("has_account"),
  v.literal("blocked"),
);
const blockRow = v.object({ email: v.string(), reason: v.union(v.string(), v.null()) });

const emailSchema = z.email();

const ruleForEmail = async (ctx: QueryCtx | MutationCtx, email: string) =>
  ctx.db
    .query("accessRules")
    .withIndex("by_email", (q) => q.eq("email", email))
    .first();

export const ruleFor = internalQuery({
  args: { email: v.string() },
  returns: v.union(v.literal("invited"), v.literal("blocked"), v.null()),
  handler: async (ctx, args): Promise<AccessRuleKind | null> => {
    const email = normalizeEmail(args.email);
    const row = await ruleForEmail(ctx, email);
    // An `invited` row is one `moveInvitations` has not reached yet.
    if (row) return row.kind;
    return (await isInvited(ctx, email)) ? "invited" : null;
  },
});

export const invite = internalMutation({
  args: { emails: v.array(v.string()) },
  returns: v.object({
    results: v.array(v.object({ email: v.string(), result: inviteResult })),
  }),
  handler: async (
    ctx,
    { emails },
  ): Promise<{ results: { email: string; result: InviteResult }[] }> => {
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
    const { skipped } = await inviteByCommand(ctx, normalized);
    const reasons = new Map(skipped.map(({ email, reason }) => [email, reason]));
    const results = await Promise.all(
      normalized.map(async (email) => {
        const rule = await ruleForEmail(ctx, email);
        if (rule?.kind === "blocked") return { email, result: "blocked" as const };
        const reason = reasons.get(email);
        if (reason === undefined) return { email, result: "invited" as const };
        if (reason === "invalid") throw new ConvexError("emails holds an invalid address");
        return {
          email,
          result: reason === "pending" ? ("already_invited" as const) : ("has_account" as const),
        };
      }),
    );
    return { results };
  },
});

// `deleteMany` returns one page per call, so block loops until the last page.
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

export const endSessions = internalMutation({
  args: { userId: v.string() },
  returns: v.null(),
  handler: async (ctx, { userId }) => {
    await deleteAllSessions(ctx, userId);
    return null;
  },
});

export const block = internalMutation({
  args: { userId: v.string(), reason: v.optional(v.string()) },
  returns: v.object({ found: v.boolean() }),
  handler: async (ctx, { userId, reason }) => {
    const user = (await ctx.runQuery(components.betterAuth.adapter.findOne, {
      model: "user",
      where: [{ field: "_id", value: userId }],
    })) as { email: string } | null;
    if (!user) return { found: false };
    const email = normalizeEmail(user.email);
    const existing = await ruleForEmail(ctx, email);
    if (existing) await ctx.db.patch(existing._id, { kind: "blocked", reason });
    else {
      await ctx.db.insert("accessRules", { email, kind: "blocked", reason, createdAt: Date.now() });
    }
    await deleteAllSessions(ctx, userId);
    return { found: true };
  },
});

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

/** The blocks on the addresses of one page of accounts, which come in email order. */
export const blockedBetween = internalQuery({
  args: { from: v.string(), to: v.string() },
  returns: v.array(blockRow),
  handler: async (ctx, { from, to }) => {
    const rows = await ctx.db
      .query("accessRules")
      .withIndex("by_kind_email", (q) =>
        q.eq("kind", "blocked").gte("email", from).lte("email", to),
      )
      .collect();
    return rows.map(({ email, reason }) => ({ email, reason: reason ?? null }));
  },
});

export const blockedAfter = internalQuery({
  args: { after: v.string(), limit: v.number() },
  returns: v.array(blockRow),
  handler: async (ctx, { after, limit }) => {
    const rows = await ctx.db
      .query("accessRules")
      .withIndex("by_kind_email", (q) => q.eq("kind", "blocked").gt("email", after))
      .take(limit);
    return rows.map(({ email, reason }) => ({ email, reason: reason ?? null }));
  },
});

/**
 * Moves the invitations written before the panel used Admin Kit's. Every deploy calls it
 * (scripts/server/upgrade.ts); with none left it does nothing. `ruleFor` honors a row until then.
 */
export const moveInvitations = internalMutation({
  args: {},
  returns: v.object({ moved: v.number() }),
  handler: async (ctx): Promise<{ moved: number }> => {
    const rows = await ctx.db
      .query("accessRules")
      .withIndex("by_kind_created", (q) => q.eq("kind", "invited"))
      .take(MOVE_BATCH);
    for (const row of rows) {
      const where = [{ field: "email", value: row.email }];
      const existing = await ctx.runQuery(components.adminKit.store.read, {
        op: "findOne",
        model: "peopleInvitation",
        where,
      });
      if (!existing) {
        await ctx.runMutation(components.adminKit.store.write, {
          op: "create",
          model: "peopleInvitation",
          data: {
            email: row.email,
            status: "pending",
            createdAt: { __adminKitDate: row.createdAt },
          },
        });
      }
      await ctx.db.delete(row._id);
    }
    if (rows.length === MOVE_BATCH) {
      await ctx.scheduler.runAfter(0, internal.accessRules.moveInvitations, {});
    }
    return { moved: rows.length };
  },
});

export const hasAnyone = internalQuery({
  args: {},
  returns: v.boolean(),
  handler: async (ctx) => {
    const waiting = await ctx.db
      .query("accessRules")
      .withIndex("by_kind_created", (q) => q.eq("kind", "invited"))
      .first();
    if (waiting) return true;
    const invitation = await ctx.runQuery(components.adminKit.store.read, {
      op: "findOne",
      model: "peopleInvitation",
      where: [{ field: "status", value: "pending" }],
    });
    if (invitation) return true;
    const { page } = (await ctx.runQuery(components.betterAuth.adapter.findMany, {
      model: "user",
      paginationOpts: { cursor: null, numItems: 1 },
    })) as { page: unknown[] };
    return page.length > 0;
  },
});
