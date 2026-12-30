/** The asset routes, over the same use cases as `apps/server-hono/src/modules/cloud`. */
import { cloudContract, toOrpcError } from "@kaipu/api-contract";
import {
  cancelUpload,
  confirmUpload,
  createUploadIntent,
  deleteCloudCopy,
  getAssetDownloadUrl,
  listCloudAssets,
  setAutoUploadExclusion,
} from "@kaipu/application";
import { QuotaExceededError, toAssetSummary } from "@kaipu/domain/schemas";
import type { R2Storage } from "@kaipu/infra-storage";
import { implement, ORPCError } from "@orpc/server";

import { ConvexCloudAccessRepository } from "../cloudAccessRepository";
import { ConvexCloudAssetRepository } from "../cloudAssetRepository";
import { entitlementsFor } from "../entitlements";
import { ConfigError } from "../env";
import { logEvent } from "../events";
import { getStorage } from "../storage";
import { authMiddleware, type ApiContext } from "./context";

const impl = implement(cloudContract).$context<ApiContext>();

const notFound = (): never => {
  throw new ORPCError("NOT_FOUND", { message: "Asset not found" });
};

/** The bucket, or 503: a server with no bucket, or half of one, cannot move objects. */
function bucket(): R2Storage {
  try {
    const storage = getStorage();
    if (storage) return storage;
  } catch (err) {
    if (!(err instanceof ConfigError)) throw err;
    // Variable names only.
    console.error(err.message);
  }
  throw new ORPCError("SERVICE_UNAVAILABLE", {
    message: "Cloud storage is not configured on this server",
  });
}

export const cloudRouter = impl.router({
  createUploadIntent: impl.createUploadIntent
    .use(authMiddleware)
    .handler(async ({ input, context }) => {
      const { ctx, limits, userId } = context;
      try {
        const data = await createUploadIntent({
          assets: new ConvexCloudAssetRepository(ctx),
          access: new ConvexCloudAccessRepository(ctx),
          storage: bucket(),
          userId,
          entitlements: await entitlementsFor(ctx, userId, limits),
          input,
        });
        logEvent({
          name: "cloud.intent.created",
          userId,
          assetId: input.assetId,
          revisionId: data.revisionId,
          reservedBytes: input.sizeBytes + (input.thumbnail?.sizeBytes ?? 0),
        });
        return { data, error: null };
      } catch (err) {
        logEvent({
          name: "cloud.intent.rejected",
          userId,
          reason: err instanceof Error ? err.name : "unknown",
          missingBytes: err instanceof QuotaExceededError ? err.missingBytes : undefined,
        });
        throw toOrpcError(err);
      }
    }),

  confirmUpload: impl.confirmUpload.use(authMiddleware).handler(async ({ input, context }) => {
    const { ctx, userId } = context;
    try {
      const data = await confirmUpload({
        assets: new ConvexCloudAssetRepository(ctx),
        storage: bucket(),
        userId,
        assetId: input.assetId,
        revisionId: input.revisionId,
      });
      if (!data) return notFound();
      logEvent({
        name: "cloud.confirm.ok",
        userId,
        revisionId: input.revisionId,
        sizeBytes: data.sizeBytes ?? 0,
      });
      return { data, error: null };
    } catch (err) {
      logEvent({
        name: "cloud.confirm.failed",
        userId,
        revisionId: input.revisionId,
        reason: err instanceof Error ? err.name : "unknown",
      });
      throw toOrpcError(err);
    }
  }),

  cancelUpload: impl.cancelUpload.use(authMiddleware).handler(async ({ input, context }) => {
    const { ctx, userId } = context;
    const result = await cancelUpload({
      assets: new ConvexCloudAssetRepository(ctx),
      storage: bucket(),
      userId,
      assetId: input.assetId,
      revisionId: input.revisionId,
    });
    if (!result) return notFound();
    if (!result.released && result.reason === "deferred") {
      logEvent({
        name: "cloud.cancel.deferred",
        userId,
        revisionId: input.revisionId,
        settlesAt: result.settlesAt.toISOString(),
      });
    }
    return { data: { released: result.released }, error: null };
  }),

  list: impl.list.use(authMiddleware).handler(async ({ input, context }) => {
    const data = await listCloudAssets({
      assets: new ConvexCloudAssetRepository(context.ctx),
      userId: context.userId,
      cursor: input.cursor ?? null,
      limit: input.limit,
    });
    return { data, error: null };
  }),

  get: impl.get.use(authMiddleware).handler(async ({ input, context }) => {
    const assets = new ConvexCloudAssetRepository(context.ctx);
    const found = await assets.findAsset(context.userId, input.assetId);
    if (!found) return notFound();
    return { data: toAssetSummary(found.asset, found.current), error: null };
  }),

  downloadUrl: impl.downloadUrl.use(authMiddleware).handler(async ({ input, context }) => {
    const data = await getAssetDownloadUrl({
      assets: new ConvexCloudAssetRepository(context.ctx),
      storage: bucket(),
      userId: context.userId,
      assetId: input.assetId,
    });
    if (!data) return notFound();
    return { data, error: null };
  }),

  deleteCloudCopy: impl.deleteCloudCopy.use(authMiddleware).handler(async ({ input, context }) => {
    const { ctx, userId } = context;
    try {
      const data = await deleteCloudCopy({
        assets: new ConvexCloudAssetRepository(ctx),
        storage: bucket(),
        userId,
        assetId: input.assetId,
      });
      if (!data) return notFound();
      if (data.deferredUntil) {
        logEvent({
          name: "cloud.delete.deferred",
          userId,
          assetId: input.assetId,
          settlesAt: data.deferredUntil.toISOString(),
        });
      }
      logEvent({ name: "cloud.delete.ok", userId, assetId: input.assetId });
      return { data: { deleted: data.deleted }, error: null };
    } catch (err) {
      logEvent({
        name: "cloud.delete.failed",
        userId,
        assetId: input.assetId,
        error: err instanceof Error ? err.name : "unknown",
      });
      throw err;
    }
  }),

  setAutoUploadExclusion: impl.setAutoUploadExclusion
    .use(authMiddleware)
    .handler(async ({ input, context }) => {
      const data = await setAutoUploadExclusion({
        assets: new ConvexCloudAssetRepository(context.ctx),
        userId: context.userId,
        assetId: input.assetId,
        excluded: input.excluded,
      });
      if (!data) return notFound();
      return { data, error: null };
    }),
});
