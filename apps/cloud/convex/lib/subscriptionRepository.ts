/** `ISubscriptionRepository` for an action, over `subscriptions.ts`. */
import type { ISubscriptionRepository } from "@kaipu/domain/repositories";
import type { SubscriptionBase } from "@kaipu/domain/schemas";

import { internal } from "../_generated/api";
import type { RunCtx } from "./cloudAssetRepository";
import { toSubscription } from "./subscriptionRows";

export class ConvexSubscriptionRepository implements ISubscriptionRepository {
  constructor(private ctx: RunCtx) {}

  async findByUserId(userId: string): Promise<SubscriptionBase | null> {
    const row = await this.ctx.runQuery(internal.subscriptions.findByUserId, { userId });
    return row ? toSubscription(row) : null;
  }
}
