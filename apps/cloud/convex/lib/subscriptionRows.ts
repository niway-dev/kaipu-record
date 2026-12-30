/** A `subscriptions` row as a value that can cross a function boundary, and back to the domain. */
import { planSchema, type SubscriptionBase } from "@kaipu/domain/schemas";
import { v, type Infer } from "convex/values";

import type { Doc } from "../_generated/dataModel";

export const subscriptionRow = v.object({
  id: v.string(),
  userId: v.string(),
  plan: v.string(),
  status: v.union(v.literal("active"), v.literal("canceled"), v.literal("past_due")),
  currentPeriodEnd: v.union(v.number(), v.null()),
  provider: v.union(v.literal("manual"), v.literal("stripe"), v.literal("autumn")),
  providerRef: v.union(v.string(), v.null()),
  createdAt: v.number(),
  updatedAt: v.number(),
});

export function toRow(doc: Doc<"subscriptions">): Infer<typeof subscriptionRow> {
  return {
    id: doc._id,
    userId: doc.userId,
    plan: doc.plan,
    status: doc.status,
    currentPeriodEnd: doc.currentPeriodEnd ?? null,
    provider: doc.provider,
    providerRef: doc.providerRef ?? null,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

export function toSubscription(row: Infer<typeof subscriptionRow>): SubscriptionBase {
  return {
    ...row,
    plan: planSchema.parse(row.plan),
    currentPeriodEnd: row.currentPeriodEnd === null ? null : new Date(row.currentPeriodEnd),
    createdAt: new Date(row.createdAt),
    updatedAt: new Date(row.updatedAt),
  };
}
