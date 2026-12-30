/**
 * Subscription rows. `grantManual` and `revokeManual` are the operator's commands:
 *
 *   convex run subscriptions:grantManual '{"email":"ana@example.com"}'
 *   convex run subscriptions:revokeManual '{"email":"ana@example.com"}'
 */
import { grantManualPlan, ManualPlanGrantError, revokeManualPlan } from "@kaipu/application";
import type { IManualPlanGrantRepository } from "@kaipu/domain/repositories";
import { planSchema } from "@kaipu/domain/schemas";
import { ConvexError, v } from "convex/values";

import { components } from "./_generated/api";
import { internalMutation, internalQuery, type MutationCtx } from "./_generated/server";
import { subscriptionRow, toRow, toSubscription } from "./lib/subscriptionRows";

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

/** The grant use case's port, inside one transaction. */
function manualGrants(ctx: MutationCtx): IManualPlanGrantRepository {
  const rowOf = (userId: string) =>
    ctx.db
      .query("subscriptions")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .unique();
  return {
    async findUserIdByEmail(email) {
      const user = (await ctx.runQuery(components.betterAuth.adapter.findOne, {
        model: "user",
        where: [{ field: "email", value: email }],
      })) as { _id: string } | null;
      return user?._id ?? null;
    },
    async findByUserId(userId) {
      const doc = await rowOf(userId);
      return doc ? toSubscription(toRow(doc)) : null;
    },
    async upsertManualGrant(userId, plan) {
      const now = Date.now();
      const grant = {
        userId,
        plan,
        status: "active" as const,
        currentPeriodEnd: undefined,
        provider: "manual" as const,
        providerRef: undefined,
        updatedAt: now,
      };
      const existing = await rowOf(userId);
      if (existing) await ctx.db.patch(existing._id, grant);
      else await ctx.db.insert("subscriptions", { ...grant, createdAt: now });
      return toSubscription(toRow((await rowOf(userId))!));
    },
    async deleteByUserId(userId) {
      const existing = await rowOf(userId);
      if (existing) await ctx.db.delete(existing._id);
    },
  };
}

/** A `ConvexError` keeps its message in `convex run` on a production deployment. */
async function operatorCommand<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if (err instanceof ManualPlanGrantError) throw new ConvexError(err.message);
    throw err;
  }
}

export const grantManual = internalMutation({
  args: { email: v.string(), plan: v.optional(v.string()) },
  returns: v.object({ userId: v.string(), plan: v.string() }),
  handler: (ctx, { email, plan }) =>
    operatorCommand(async () => {
      const parsed = planSchema.safeParse(plan ?? "pro");
      if (!parsed.success) {
        throw new ConvexError(`Unknown plan; use one of: ${planSchema.options.join(", ")}`);
      }
      const row = await grantManualPlan({ repo: manualGrants(ctx), email, plan: parsed.data });
      return { userId: row.userId, plan: row.plan };
    }),
});

export const revokeManual = internalMutation({
  args: { email: v.string() },
  returns: v.object({ removed: v.boolean() }),
  handler: (ctx, { email }) =>
    operatorCommand(async () => ({
      removed: await revokeManualPlan({ repo: manualGrants(ctx), email }),
    })),
});
