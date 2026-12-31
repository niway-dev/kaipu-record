/**
 * Subscription rows and their append-only history. `grantManual` and `revokeManual` are the
 * operator's commands:
 *
 *   convex run subscriptions:grantManual '{"email":"ana@example.com"}'
 *   convex run subscriptions:grantManual '{"email":"ana@example.com","months":3}'
 *   convex run subscriptions:revokeManual '{"email":"ana@example.com"}'
 */
import {
  ManualGrantPeriodError,
  manualGrantPeriod,
  planSchema,
  type Plan,
} from "@kaipu/domain/schemas";
import { ConvexError, v } from "convex/values";

import { components } from "./_generated/api";
import { internalMutation, internalQuery, type MutationCtx } from "./_generated/server";
import { normalizeEmail } from "./lib/signupGate";
import {
  subscriptionEventRow,
  subscriptionRow,
  toEvent,
  toRow,
  toSubscription,
} from "./lib/subscriptionRows";

const grantResult = v.union(
  v.literal("granted"),
  v.literal("renewed"),
  v.literal("open_ended"),
  v.literal("changed"),
  v.literal("provider_owned"),
  v.literal("not_found"),
);

const revokeResult = v.union(
  v.literal("revoked"),
  v.literal("changed"),
  v.literal("provider_owned"),
  v.literal("not_found"),
);

type EventSource = "ops" | "command";

type GrantOutcome =
  | { result: "granted" | "renewed" | "open_ended" | "changed" | "not_found" }
  | { result: "provider_owned"; provider: string };

type RevokeOutcome =
  | { result: "revoked" | "changed" | "not_found" }
  | { result: "provider_owned"; provider: string };

const rowOf = (ctx: MutationCtx, userId: string) =>
  ctx.db
    .query("subscriptions")
    .withIndex("by_user", (q) => q.eq("userId", userId))
    .unique();

async function findUserIdByEmail(ctx: MutationCtx, email: string): Promise<string | null> {
  const user = (await ctx.runQuery(components.betterAuth.adapter.findOne, {
    model: "user",
    where: [{ field: "email", value: normalizeEmail(email) }],
  })) as { _id: string } | null;
  return user?._id ?? null;
}

async function accountExists(ctx: MutationCtx, userId: string): Promise<boolean> {
  const user = (await ctx.runQuery(components.betterAuth.adapter.findOne, {
    model: "user",
    where: [{ field: "_id", value: userId }],
  })) as { _id: string } | null;
  return user !== null;
}

/** The single write path for a manual grant: the current row and its event, in this transaction. */
async function applyGrant(
  ctx: MutationCtx,
  params: {
    userId: string;
    plan: Plan;
    months: number | null;
    note?: string;
    source: EventSource;
    nowMs: number;
    /** Undefined for commands, which do not check the row version they saw. */
    expectedUpdatedAt?: number | null;
  },
): Promise<GrantOutcome> {
  const { userId, plan, months, source, nowMs } = params;
  if (!(await accountExists(ctx, userId))) return { result: "not_found" };
  const existing = await rowOf(ctx, userId);
  if (existing && existing.provider !== "manual") {
    return { result: "provider_owned", provider: existing.provider };
  }
  if (params.expectedUpdatedAt !== undefined) {
    const seen = params.expectedUpdatedAt;
    if (existing === null) {
      if (seen !== null) return { result: "changed" };
    } else if (seen === null || seen !== existing.updatedAt) {
      return { result: "changed" };
    }
  }
  const now = new Date(nowMs);
  const period = manualGrantPeriod(
    existing ? toSubscription(toRow(existing)) : null,
    plan,
    months,
    now,
  );
  if (period.kind === "open-ended") return { result: "open_ended" };

  const updatedAt = existing ? Math.max(nowMs, existing.updatedAt + 1) : nowMs;
  const fields = {
    plan,
    status: "active" as const,
    currentPeriodEnd: period.end === null ? undefined : period.end.getTime(),
    provider: "manual" as const,
    providerRef: undefined,
    updatedAt,
  };
  if (existing) await ctx.db.patch(existing._id, fields);
  else await ctx.db.insert("subscriptions", { ...fields, userId, createdAt: nowMs });

  const note = params.note?.trim();
  await ctx.db.insert("subscriptionEvents", {
    userId,
    kind: period.kind,
    source,
    plan,
    ...(months === null ? {} : { months }),
    periodStart: period.start.getTime(),
    ...(period.end === null ? {} : { periodEnd: period.end.getTime() }),
    ...(note ? { note } : {}),
    createdAt: nowMs,
  });
  return { result: period.kind };
}

/** The single write path for a manual removal: deletes the row and appends the event. */
async function applyRevoke(
  ctx: MutationCtx,
  params: {
    userId: string;
    source: EventSource;
    nowMs: number;
    /** Undefined for commands, which do not check the row version they saw. */
    expectedUpdatedAt?: number;
  },
): Promise<RevokeOutcome> {
  const { userId, source, nowMs } = params;
  if (!(await accountExists(ctx, userId))) return { result: "not_found" };
  const existing = await rowOf(ctx, userId);
  if (!existing) return { result: "changed" };
  if (existing.provider !== "manual") {
    return { result: "provider_owned", provider: existing.provider };
  }
  if (params.expectedUpdatedAt !== undefined && existing.updatedAt !== params.expectedUpdatedAt) {
    return { result: "changed" };
  }
  await ctx.db.delete(existing._id);
  await ctx.db.insert("subscriptionEvents", {
    userId,
    kind: "revoked",
    source,
    plan: existing.plan,
    periodEnd: nowMs,
    createdAt: nowMs,
  });
  return { result: "revoked" };
}

/** A `ConvexError` keeps its message in `convex run` on a production deployment. */
async function operatorCommand<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if (err instanceof ManualGrantPeriodError) throw new ConvexError(err.message);
    throw err;
  }
}

export const findByUserId = internalQuery({
  args: { userId: v.string() },
  returns: v.union(subscriptionRow, v.null()),
  handler: async (ctx, { userId }) => {
    const doc = await ctx.db
      .query("subscriptions")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .unique();
    return doc ? toRow(doc) : null;
  },
});

export const grantPlan = internalMutation({
  args: {
    userId: v.string(),
    months: v.union(v.number(), v.null()),
    note: v.optional(v.string()),
    expectedUpdatedAt: v.union(v.number(), v.null()),
  },
  returns: v.object({ result: grantResult }),
  handler: (ctx, { userId, months, note, expectedUpdatedAt }) =>
    operatorCommand(async () => {
      const outcome = await applyGrant(ctx, {
        userId,
        plan: "pro",
        months,
        ...(note === undefined ? {} : { note }),
        source: "ops",
        nowMs: Date.now(),
        expectedUpdatedAt,
      });
      return { result: outcome.result };
    }),
});

export const revokePlan = internalMutation({
  args: { userId: v.string(), expectedUpdatedAt: v.number() },
  returns: v.object({ result: revokeResult }),
  handler: (ctx, { userId, expectedUpdatedAt }) =>
    operatorCommand(async () => {
      const outcome = await applyRevoke(ctx, {
        userId,
        source: "ops",
        nowMs: Date.now(),
        expectedUpdatedAt,
      });
      return { result: outcome.result };
    }),
});

export const history = internalQuery({
  args: { userId: v.string() },
  returns: v.array(subscriptionEventRow),
  handler: async (ctx, { userId }) => {
    const docs = await ctx.db
      .query("subscriptionEvents")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .order("desc")
      .take(100);
    return docs.map(toEvent);
  },
});

/** One query for a whole page of accounts: blocked rule, subscription row and used storage. */
export const accountFacts = internalQuery({
  args: {
    accounts: v.array(v.object({ userId: v.string(), email: v.string() })),
  },
  returns: v.array(
    v.object({
      blocked: v.boolean(),
      subscription: v.union(subscriptionRow, v.null()),
      usedBytes: v.number(),
    }),
  ),
  handler: async (ctx, { accounts }) =>
    Promise.all(
      accounts.map(async ({ userId, email }) => {
        const [rule, subscription, storage] = await Promise.all([
          ctx.db
            .query("accessRules")
            .withIndex("by_email", (q) => q.eq("email", normalizeEmail(email)))
            .first(),
          ctx.db
            .query("subscriptions")
            .withIndex("by_user", (q) => q.eq("userId", userId))
            .unique(),
          ctx.db
            .query("cloudStorageAccounts")
            .withIndex("by_user", (q) => q.eq("userId", userId))
            .unique(),
        ]);
        return {
          blocked: rule?.kind === "blocked",
          subscription: subscription ? toRow(subscription) : null,
          usedBytes: storage?.usedBytes ?? 0,
        };
      }),
    ),
});

export const grantManual = internalMutation({
  args: {
    email: v.string(),
    plan: v.optional(v.string()),
    months: v.optional(v.union(v.number(), v.null())),
  },
  returns: v.object({ userId: v.string(), plan: v.string() }),
  handler: (ctx, { email, plan, months }) =>
    operatorCommand(async () => {
      const parsed = planSchema.safeParse(plan ?? "pro");
      if (!parsed.success) {
        throw new ConvexError(`Unknown plan; use one of: ${planSchema.options.join(", ")}`);
      }
      const userId = await findUserIdByEmail(ctx, email);
      if (userId === null) throw new ConvexError(`No account uses the email ${email}.`);
      const outcome = await applyGrant(ctx, {
        userId,
        plan: parsed.data,
        months: months ?? null,
        source: "command",
        nowMs: Date.now(),
      });
      if (outcome.result === "not_found") {
        throw new ConvexError(`No account uses the email ${email}.`);
      }
      if (outcome.result === "provider_owned") {
        throw new ConvexError(
          `The subscription for ${email} is managed by ${outcome.provider}; change it there.`,
        );
      }
      return { userId, plan: parsed.data };
    }),
});

export const revokeManual = internalMutation({
  args: { email: v.string() },
  returns: v.object({ removed: v.boolean() }),
  handler: (ctx, { email }) =>
    operatorCommand(async () => {
      const userId = await findUserIdByEmail(ctx, email);
      if (userId === null) throw new ConvexError(`No account uses the email ${email}.`);
      const outcome = await applyRevoke(ctx, {
        userId,
        source: "command",
        nowMs: Date.now(),
      });
      if (outcome.result === "not_found") {
        throw new ConvexError(`No account uses the email ${email}.`);
      }
      if (outcome.result === "provider_owned") {
        throw new ConvexError(
          `The subscription for ${email} is managed by ${outcome.provider}; change it there.`,
        );
      }
      return { removed: outcome.result === "revoked" };
    }),
});
