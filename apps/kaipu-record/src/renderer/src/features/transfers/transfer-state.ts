import type { TransferView } from "@shared/types/cloud-transfers";
import type { CloudReadiness } from "@shared/cloud-transfers-selectors";
import type { LibraryVideo } from "@renderer/features/library/types";

/** Latest transfer per asset, merged onto the Library view model for the card, row and panel. */
export function attachTransfers(
  videos: readonly LibraryVideo[],
  transfers: readonly TransferView[],
): LibraryVideo[] {
  if (transfers.length === 0) return [...videos];
  const byAsset = new Map<string, TransferView>();
  for (const transfer of transfers) {
    const previous = byAsset.get(transfer.assetId);
    if (!previous || transfer.updatedAt >= previous.updatedAt)
      byAsset.set(transfer.assetId, transfer);
  }
  return videos.map((video) => {
    const transfer = byAsset.get(video.assetId);
    if (!transfer) return video;
    const next: LibraryVideo["transfer"] = transfer.progress
      ? { state: transfer.state, progress: transfer.progress }
      : { state: transfer.state };
    return { ...video, transfer: next };
  });
}

export function latestTransferFor(
  transfers: readonly TransferView[],
  assetId: string,
): TransferView | null {
  let found: TransferView | null = null;
  for (const transfer of transfers) {
    if (transfer.assetId !== assetId) continue;
    if (!found || transfer.updatedAt >= found.updatedAt) found = transfer;
  }
  return found;
}

/** A first upload only: local file present and uploadable, not yet in cloud, no transfer running. */
export function isUploadEligible(video: LibraryVideo): boolean {
  return (
    video.id !== null &&
    video.kind !== "gif" &&
    video.availability === "local" &&
    !video.metadataIssue &&
    video.evicted !== "media" &&
    !video.stillCopying &&
    !video.notInLibrary &&
    (video.transfer.state === "idle" || video.transfer.state === "failed")
  );
}

export function canStartUpload(video: LibraryVideo, readiness: CloudReadiness): boolean {
  return readiness === "ready" && isUploadEligible(video);
}

export function canOfferLocalOnlySwitch(video: LibraryVideo, readiness: CloudReadiness): boolean {
  return readiness === "local-only" && isUploadEligible(video);
}

/** Downloads work in every upload mode, but only for cloud-only items and a verified account. */
export function canStartDownload(video: LibraryVideo, readiness: CloudReadiness): boolean {
  if (video.availability !== "cloud") return false;
  return readiness === "ready" || readiness === "local-only" || readiness === "uploads-paused";
}

export function isCloudAccountReadiness(readiness: CloudReadiness): boolean {
  return (
    readiness === "ready" ||
    readiness === "local-only" ||
    readiness === "uploads-paused" ||
    readiness === "not-available" ||
    readiness === "unknown"
  );
}
