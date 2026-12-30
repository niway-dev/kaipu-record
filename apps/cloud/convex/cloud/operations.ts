/**
 * The cloud use cases, wired to Convex and the bucket, as internal actions. There are no HTTP
 * routes yet: this is how an operator drives the path with `convex run`.
 *
 * Results carry signed URLs, so they go to the caller only and are never logged.
 */
import {
  cancelUpload,
  confirmUpload,
  createUploadIntent,
  deleteCloudCopy,
  getAssetDownloadUrl,
  getStorageUsage,
  listCloudAssets,
} from "@kaipu/application";
import {
  createUploadIntentSchema,
  deriveEntitlements,
  type Entitlements,
} from "@kaipu/domain/schemas";
import { v } from "convex/values";

import { internalAction } from "../_generated/server";
import { ConvexCloudAccessRepository } from "../lib/cloudAccessRepository";
import { ConvexCloudAssetRepository, type RunCtx } from "../lib/cloudAssetRepository";
import { getStorage } from "../lib/storage";

const owner = { userId: v.string() };
const asset = { ...owner, assetId: v.string() };
const revision = { ...asset, revisionId: v.string() };

function requireStorage() {
  const storage = getStorage();
  if (!storage) throw new Error("uploads are unavailable: no R2_ variables are set");
  return storage;
}

/** Plans are not read yet, so every account has the free capacity. */
async function entitlementsOf(ctx: RunCtx, userId: string): Promise<Entitlements> {
  const cloudAccess = await new ConvexCloudAccessRepository(ctx).hasAccess(userId);
  return deriveEntitlements(null, new Date(), { cloudAccess });
}

/** Dates are not Convex values: they leave as ISO strings. */
const plain = (result: unknown): unknown => JSON.parse(JSON.stringify(result));

export const createIntent = internalAction({
  args: { ...owner, input: v.any() },
  returns: v.any(),
  handler: async (ctx, { userId, input }): Promise<unknown> =>
    plain(
      await createUploadIntent({
        assets: new ConvexCloudAssetRepository(ctx),
        access: new ConvexCloudAccessRepository(ctx),
        storage: requireStorage(),
        userId,
        entitlements: await entitlementsOf(ctx, userId),
        input: createUploadIntentSchema.parse(input),
      }),
    ),
});

export const confirm = internalAction({
  args: revision,
  returns: v.any(),
  handler: async (ctx, args): Promise<unknown> =>
    plain(
      await confirmUpload({
        ...args,
        assets: new ConvexCloudAssetRepository(ctx),
        storage: requireStorage(),
      }),
    ),
});

export const cancel = internalAction({
  args: revision,
  returns: v.any(),
  handler: async (ctx, args): Promise<unknown> =>
    plain(
      await cancelUpload({
        ...args,
        assets: new ConvexCloudAssetRepository(ctx),
        storage: requireStorage(),
      }),
    ),
});

export const list = internalAction({
  args: { ...owner, cursor: v.optional(v.string()), limit: v.optional(v.number()) },
  returns: v.any(),
  handler: async (ctx, { userId, cursor, limit }): Promise<unknown> =>
    plain(
      await listCloudAssets({
        assets: new ConvexCloudAssetRepository(ctx),
        userId,
        cursor: cursor ?? null,
        limit: limit ?? 50,
      }),
    ),
});

export const usage = internalAction({
  args: owner,
  returns: v.any(),
  handler: async (ctx, { userId }): Promise<unknown> =>
    plain(
      await getStorageUsage({
        assets: new ConvexCloudAssetRepository(ctx),
        access: new ConvexCloudAccessRepository(ctx),
        userId,
        entitlements: await entitlementsOf(ctx, userId),
      }),
    ),
});

export const downloadUrl = internalAction({
  args: asset,
  returns: v.any(),
  handler: async (ctx, args): Promise<unknown> =>
    plain(
      await getAssetDownloadUrl({
        ...args,
        assets: new ConvexCloudAssetRepository(ctx),
        storage: requireStorage(),
      }),
    ),
});

export const remove = internalAction({
  args: asset,
  returns: v.any(),
  handler: async (ctx, args): Promise<unknown> =>
    plain(
      await deleteCloudCopy({
        ...args,
        assets: new ConvexCloudAssetRepository(ctx),
        storage: requireStorage(),
      }),
    ),
});
