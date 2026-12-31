import { DOWNLOAD_URL_TTL_SECONDS } from "@kaipu/domain/constants";
import type { ICloudAssetRepository } from "@kaipu/domain/repositories";
import { downloadFileName, toAssetSummary, type CloudAssetSummary } from "@kaipu/domain/schemas";
import type { IStorageService } from "@kaipu/domain/services";

/**
 * Presigned GETs for the owner's current ready revision; null otherwise (never reveals
 * existence). `downloadUrl` is for reading it in place, `attachmentUrl` for saving it.
 */
export async function getAssetDownloadUrl(params: {
  assets: ICloudAssetRepository;
  storage: IStorageService;
  userId: string;
  assetId: string;
  now?: Date;
}): Promise<{
  asset: CloudAssetSummary;
  downloadUrl: string;
  attachmentUrl: string;
  expiresAt: Date;
} | null> {
  const found = await params.assets.findAsset(params.userId, params.assetId);
  if (!found?.current || found.current.status !== "ready") return null;
  const { storageKey, contentType } = found.current;
  const options = { expiresInSeconds: DOWNLOAD_URL_TTL_SECONDS };
  const downloadUrl = await params.storage.createDownloadUrl(storageKey, options);
  const attachmentUrl = await params.storage.createDownloadUrl(storageKey, {
    ...options,
    downloadFilename: downloadFileName(found.asset.title, contentType),
  });
  const now = params.now ?? new Date();
  return {
    asset: toAssetSummary(found.asset, found.current),
    downloadUrl,
    attachmentUrl,
    expiresAt: new Date(now.getTime() + DOWNLOAD_URL_TTL_SECONDS * 1000),
  };
}
