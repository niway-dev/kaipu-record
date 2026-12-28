import type { ICloudAssetRepository } from "@kaipu/domain/repositories";
import {
  UploadVerificationError,
  toAssetSummary,
  type CloudAssetSummary,
} from "@kaipu/domain/schemas";
import type { IStorageService, ObjectMetadata } from "@kaipu/domain/services";

function baseType(contentType: string | null): string {
  return (contentType ?? "").toLowerCase().split(";")[0]?.trim() ?? "";
}

/**
 * Promote a reserved revision once storage holds exactly the declared bytes.
 * Owner-scoped; returns null for a stranger. Idempotent: confirming a ready
 * revision returns it without touching accounting.
 */
export async function confirmUpload(params: {
  assets: ICloudAssetRepository;
  storage: IStorageService;
  userId: string;
  assetId: string;
  revisionId: string;
  now?: Date;
}): Promise<CloudAssetSummary | null> {
  const { assets, storage, userId, assetId, revisionId } = params;
  const revision = await assets.findRevision(userId, assetId, revisionId);
  if (!revision) return null;

  if (revision.status === "reserved") {
    const head = await storage.headObject(revision.storageKey);
    verify(head, revision.sizeBytes, revision.contentType, revision.contentSha256);
    if (revision.thumbnailKey) {
      const thumb = await storage.headObject(revision.thumbnailKey);
      // Tickets sign content-type and checksum, so a valid thumbnail is JPEG and carries the
      // stored checksum. The exact digest cannot be compared here without persisting it.
      if (
        !thumb ||
        thumb.sizeBytes !== revision.thumbnailBytes ||
        baseType(thumb.contentType) !== "image/jpeg" ||
        thumb.checksumSha256 === null
      )
        throw new UploadVerificationError("thumbnail");
    }
    const ready = await assets.markReady(userId, revisionId, params.now ?? new Date());
    if (!ready) throw new UploadVerificationError("missing");
  } else if (revision.status !== "ready") {
    return null; // expired / deleting / deleted — nothing to confirm
  }

  const found = await assets.findAsset(userId, assetId);
  return found ? toAssetSummary(found.asset, found.current) : null;
}

function verify(
  head: ObjectMetadata | null,
  sizeBytes: number,
  contentType: string,
  sha256: string,
): void {
  if (!head) throw new UploadVerificationError("missing");
  if (head.sizeBytes !== sizeBytes) throw new UploadVerificationError("size");
  if (baseType(head.contentType) !== baseType(contentType))
    throw new UploadVerificationError("content-type");
  // Our tickets always sign x-amz-checksum-sha256 and R2 returns it on HEAD; a null checksum
  // means the object did not come through our ticket, so it is rejected the same as a mismatch.
  if (head.checksumSha256 !== sha256) throw new UploadVerificationError("checksum");
}
