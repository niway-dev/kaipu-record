import type { LibraryItem } from "@shared/types/library-item";
import type { LibraryVideo } from "./types";

/** Maps a unified library item (main-process shape) to the library UI's view model. */
export function toLibraryVideo(item: LibraryItem): LibraryVideo {
  return {
    id: item.local?.id ?? null,
    assetId: item.assetId,
    kind: item.kind,
    title: item.title,
    createdAt: item.createdAt,
    durationSeconds: item.durationSeconds,
    fileSizeBytes: item.local?.sizeBytes ?? item.cloud?.sizeBytes ?? 0,
    cloudSizeBytes: item.cloud?.sizeBytes ?? null,
    thumbnailUrl: item.local?.thumbnailUrl ?? null,
    availability: item.availability,
    comparison: item.comparison,
    editing: item.editing,
    transfer: item.transfer,
    derivedFromAssetId: item.derivedFromAssetId,
    sourceVideoAssetId: item.sourceVideoAssetId,
    sourceTimeSeconds: item.sourceTimeSeconds,
    ...(item.sourceSceneSourceId !== undefined
      ? { sourceSceneSourceId: item.sourceSceneSourceId }
      : {}),
    editSavedAt: item.editSavedAt,
    editExportedSavedAt: item.editExportedSavedAt,
    transcribedAt: item.transcribedAt,
    tagIds: item.local?.tagIds ?? [],
    gif: item.local?.gif ?? null,
    export: item.local?.export ?? null,
    editorOpenedAt: item.local?.editorOpenedAt ?? null,
    editorSavedAt: item.local?.editorSavedAt ?? null,
    favorite: item.local?.favorite === true,
    sweepKeptUntil: item.local?.sweepKeptUntil ?? null,
    capture: item.capture ?? null,
    webcam: item.local?.webcam ?? null,
    thumbnailNeedsWebcam: item.local?.thumbnailNeedsWebcam ?? false,
    metadataIssue: item.local?.metadataIssue,
    ...(item.local?.evicted ? { evicted: item.local.evicted } : {}),
    ...(item.local?.notInLibrary ? { notInLibrary: true as const } : {}),
    ...(item.local?.stillCopying ? { stillCopying: true as const } : {}),
    ...(item.local?.outside ? { outside: true as const } : {}),
  };
}
