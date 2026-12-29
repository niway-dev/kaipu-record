import type { TransferView } from "@shared/types/cloud-transfers";
import type { CloudReadiness } from "@shared/cloud-transfers-selectors";
import type { LibraryVideo } from "@renderer/features/library/types";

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
      ? { state: transfer.state, direction: transfer.direction, progress: transfer.progress }
      : { state: transfer.state, direction: transfer.direction };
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

export function canStartDownload(
  video: LibraryVideo,
  readiness: CloudReadiness,
  accountReady = false,
): boolean {
  if (video.availability !== "cloud" || !accountReady) return false;
  return (
    readiness === "ready" ||
    readiness === "local-only" ||
    readiness === "uploads-paused" ||
    readiness === "unknown"
  );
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
