/** What Kaipu itself knows about an account beyond its user row: its plan and its storage. */
import { deriveEntitlements, isSubscriptionInForce } from "@kaipu/domain/schemas";
import type { Infer } from "convex/values";

import { internal } from "../_generated/api";
import type { ActionCtx } from "../_generated/server";
import { getLimits } from "./env";
import { toSubscription, type subscriptionRow } from "./subscriptionRows";

interface AccountFact {
  subscription: Infer<typeof subscriptionRow> | null;
  usedBytes: number;
}

export type PersonFacts = {
  subscription: {
    plan: string;
    status: string;
    provider: string;
    currentPeriodEnd: number | null;
    inForce: boolean;
    updatedAt: number;
  } | null;
  storage: { usedBytes: number; capacityBytes: number | null };
};

/** One entry per id, in the same order. An id without an account reads as Free and empty. */
export async function personFacts(ctx: ActionCtx, userIds: string[]): Promise<PersonFacts[]> {
  if (userIds.length === 0) return [];
  const limits = getLimits();
  const now = new Date();
  const facts: AccountFact[] = await ctx.runQuery(internal.subscriptions.accountFacts, { userIds });
  return facts.map(({ subscription: row, usedBytes }) => {
    const sub = row ? toSubscription(row) : null;
    return {
      subscription: sub && {
        plan: sub.plan,
        status: sub.status,
        provider: sub.provider,
        currentPeriodEnd: sub.currentPeriodEnd === null ? null : sub.currentPeriodEnd.getTime(),
        inForce: isSubscriptionInForce(sub, now),
        updatedAt: sub.updatedAt.getTime(),
      },
      storage: {
        usedBytes,
        capacityBytes: deriveEntitlements(sub, now, { cloudAccess: false, limits }).features
          .cloudStorageBytes,
      },
    };
  });
}
