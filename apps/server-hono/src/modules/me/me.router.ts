import { getEntitlements, getStorageUsage } from "@kaipu/application";
import { isAdminUser } from "@kaipu/domain/schemas";
import { createDatabaseClient } from "@kaipu/infra-db/client";
import {
  CloudAccessRepository,
  CloudAssetRepository,
  SubscriptionRepository,
} from "@kaipu/infra-db/repositories";
import { implement } from "@orpc/server";
import { meContract } from "../../contract/me.contract";
import { env } from "../../env";
import { auth } from "../../lib/auth";
import { authMiddleware } from "../../middleware/auth";
import { setPasswordForSession, takeNoticesFor } from "./sign-in-methods";

const db = createDatabaseClient(env.DATABASE_URL);
const repo = new SubscriptionRepository(db);
const cloudAccessRepo = new CloudAccessRepository(db);
const assets = new CloudAssetRepository(db);

const impl = implement(meContract).$context<{ headers: Headers }>();

export const meRouter = impl.router({
  // Identity comes from authMiddleware; billing from the subscription repo and cloud access
  // (verified email) from the cloud access repo. This route is where they are composed.
  entitlements: impl.entitlements.use(authMiddleware).handler(async ({ context }) => {
    const data = await getEntitlements({ repo, cloudAccessRepo, userId: context.user.id });
    // `userId` and `admin` let the desktop decide whether to offer Admin mode
    // (features/admin-mode).
    return {
      data: {
        ...data,
        userId: context.user.id,
        admin: isAdminUser(context.user.id, env.ADMIN_USER_IDS),
      },
      error: null,
    };
  }),
  storage: impl.storage.use(authMiddleware).handler(async ({ context }) => {
    const entitlements = await getEntitlements({ repo, cloudAccessRepo, userId: context.user.id });
    const data = await getStorageUsage({
      assets,
      access: cloudAccessRepo,
      userId: context.user.id,
      entitlements,
    });
    return { data, error: null };
  }),
  setPassword: impl.setPassword
    .use(authMiddleware)
    .handler(async ({ context, input }) =>
      setPasswordForSession(auth.api, context.headers, input.newPassword),
    ),
  takeNotices: impl.takeNotices.use(authMiddleware).handler(async ({ context }) => {
    const { internalAdapter } = await auth.$context;
    return takeNoticesFor(internalAdapter, context.user.id);
  }),
});
