/** What an account may do on this server: its subscription row, under the limits enforced here. */
import { getEntitlements } from "@kaipu/application";
import type { EnforcedLimits, Entitlements } from "@kaipu/domain/schemas";

import { ConvexCloudAccessRepository } from "./cloudAccessRepository";
import type { RunCtx } from "./cloudAssetRepository";
import { ConvexSubscriptionRepository } from "./subscriptionRepository";

export function entitlementsFor(
  ctx: RunCtx,
  userId: string,
  limits: EnforcedLimits,
): Promise<Entitlements> {
  return getEntitlements({
    repo: new ConvexSubscriptionRepository(ctx),
    cloudAccessRepo: new ConvexCloudAccessRepository(ctx),
    userId,
    limits,
  });
}
