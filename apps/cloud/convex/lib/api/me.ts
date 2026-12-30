/** The signed-in account's own routes. */
import { meContract, setPasswordForSession } from "@kaipu/api-contract";
import { getStorageUsage } from "@kaipu/application";
import { implement } from "@orpc/server";

import { internal } from "../../_generated/api";
import type { ActionCtx } from "../../_generated/server";
import { ConvexCloudAccessRepository } from "../cloudAccessRepository";
import { ConvexCloudAssetRepository } from "../cloudAssetRepository";
import { entitlementsFor } from "../entitlements";
import { authMiddleware, type ApiContext } from "./context";

const impl = implement(meContract).$context<ApiContext>();

/**
 * The declared return type matters: this module is part of `internal`, so inferring a handler
 * from `internal` would be circular.
 */
function takeCredentialNotice(ctx: ActionCtx, userId: string): Promise<boolean> {
  return ctx.runMutation(internal.users.takeNotice, { userId, kind: "credential-dropped" });
}

export const meRouter = impl.router({
  entitlements: impl.entitlements.use(authMiddleware).handler(async ({ context }) => {
    const { ctx, env, limits, userId } = context;
    const data = await entitlementsFor(ctx, userId, limits);
    return { data: { ...data, userId, admin: env.adminUserIds.includes(userId) }, error: null };
  }),

  storage: impl.storage.use(authMiddleware).handler(async ({ context }) => {
    const { ctx, limits, userId } = context;
    const data = await getStorageUsage({
      assets: new ConvexCloudAssetRepository(ctx),
      access: new ConvexCloudAccessRepository(ctx),
      userId,
      entitlements: await entitlementsFor(ctx, userId, limits),
    });
    return { data, error: null };
  }),

  setPassword: impl.setPassword
    .use(authMiddleware)
    .handler(({ input, context }) =>
      setPasswordForSession(context.auth.api, context.sessionHeaders, input.newPassword),
    ),

  takeNotices: impl.takeNotices.use(authMiddleware).handler(async ({ context }) => {
    const credentialDropped = await takeCredentialNotice(context.ctx, context.userId);
    return { data: { credentialDropped }, error: null };
  }),
});
