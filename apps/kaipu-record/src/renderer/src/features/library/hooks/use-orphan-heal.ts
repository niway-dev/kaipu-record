import { useEffect, useRef } from "react";
import type { LibraryVideo } from "@renderer/features/library/types";
import { healOrphanMetadata } from "@renderer/features/library/media/heal-orphan-metadata";

/** Decode a couple of files at a time — a lost `.kaipu/` can orphan a whole vault. */
const MAX_CONCURRENT_HEALS = 3;

/** A library video that is known to have a local copy — the only kind this hook
 *  can heal (there is no file to decode for a cloud-only item). */
type LocalLibraryVideo = LibraryVideo & { id: string };

/**
 * A recording whose metadata was never derived from the file: no duration (shows
 * `0:00`, editor disabled) or no poster (generic icon). Screenshots also carry a
 * zero duration, so they are explicitly excluded, and so is an item whose sidecar
 * cannot be read (main refuses to write it).
 */
export function isOrphan(video: LocalLibraryVideo): boolean {
  // Unreadable metadata is not "never derived": the sidecar exists, and a backfill would be refused.
  if (video.metadataIssue) return false;
  // An evicted file is never decoded (it would download), and a placeholder is never written
  // over an evicted poster (decision 15).
  if (video.evicted) return false;
  // A shared library file still being delivered (or with no record yet) may be truncated: a
  // duration or poster derived from it would be written into the record every Mac reads.
  if (video.stillCopying || video.notInLibrary) return false;
  return video.kind === "recording" && (video.durationSeconds === 0 || !video.thumbnailUrl);
}

/** Runs `worker` over `items` with at most `limit` in flight at once. */
async function runPool<T>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  let index = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (index < items.length) await worker(items[index++]);
  });
  await Promise.all(runners);
}

/**
 * Self-heals orphaned recordings in the background: decodes duration + poster
 * from the file (renderer-only — WebCodecs), persists them to the sidecar via
 * main, and reports each patched item through `onHealed` so the list updates in
 * place without a full reload. Realizes "heal on scan" — it runs whenever the
 * `videos` list changes (mount + Sync + vault switch).
 *
 * The `attempted` set dedupes work: an id is added before its heal starts so a
 * re-render (each patch, or a Sync) doesn't relaunch an in-flight heal. Crucially
 * an in-flight heal is NEVER cancelled by that re-render — cancelling before the
 * backfill would leave the id marked attempted yet never persisted, permanently
 * un-healed. A heal that fails/reads nothing is removed from `attempted` so a
 * later scan retries. Only `onHealed` (a state update) is gated, on unmount.
 */
export function useOrphanHeal(
  videos: LocalLibraryVideo[],
  onHealed: (video: LibraryVideo) => void,
): void {
  const attempted = useRef<Set<string>>(new Set());
  const mounted = useRef(true);
  const onHealedRef = useRef(onHealed);
  onHealedRef.current = onHealed;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    const pending = videos.filter((v) => isOrphan(v) && !attempted.current.has(v.id));
    if (pending.length === 0) return;
    for (const v of pending) attempted.current.add(v.id);

    void runPool(pending, MAX_CONCURRENT_HEALS, async (v) => {
      try {
        const meta = await healOrphanMetadata(v.id);
        if (!meta) {
          attempted.current.delete(v.id); // unreadable now — let a later scan retry
          return;
        }
        const updated = await window.electronAPI.backfillLocalRecordingMeta(v.id, meta);
        if (updated && mounted.current) {
          // Merge the freshly-decoded file fields onto the existing video rather
          // than re-mapping from a LibraryItem — a backfill only ever touches the
          // local file's own metadata, never the cloud/availability axes.
          onHealedRef.current({
            ...v,
            title: updated.title,
            durationSeconds: updated.durationSeconds,
            thumbnailUrl: updated.thumbnailUrl ?? null,
            fileSizeBytes: updated.sizeBytes,
          });
        }
      } catch {
        attempted.current.delete(v.id); // transient failure — allow a retry
      }
    });
  }, [videos]);
}
