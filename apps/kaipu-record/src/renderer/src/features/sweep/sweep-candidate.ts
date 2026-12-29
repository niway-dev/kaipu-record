import type { LibraryVideo } from "@renderer/features/library/types";
import type { SweepItem } from "@shared/sweep-session";

/** The renderer view model → the pure Sweep queue item (local items only). */
export function sweepItemFromVideo(video: LibraryVideo): SweepItem | null {
  if (video.id === null) return null;
  return {
    assetId: video.assetId,
    localId: video.id,
    kind: video.kind,
    title: video.title,
    createdAt: video.createdAt,
    sizeBytes: video.fileSizeBytes,
    availability: video.availability,
    favorite: video.favorite === true,
    sweepKeptUntil: video.sweepKeptUntil ?? null,
    readOnly: Boolean(
      video.metadataIssue ||
      video.notInLibrary ||
      video.stillCopying ||
      video.outside ||
      video.evicted === "media",
    ),
    editorOpenedAt: video.editorOpenedAt ?? null,
    derivedFromAssetId: video.derivedFromAssetId,
    evicted: video.evicted !== undefined,
    transfer: video.transfer,
    inCloud:
      video.availability === "local-and-cloud" ||
      video.availability === "cloud" ||
      video.availability === "local-unavailable",
  };
}
