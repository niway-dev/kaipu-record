/**
 * The tiles of a filmstrip with `zoom-filmstrip` on (ADR 0064, layer 3). Each tile is still an
 * `img`. What changes is where its frame comes from and when it swaps:
 *
 * - **Per file.** `FilmstripTiles` subscribes to ONE file's frames in the shared store, so a frame
 *   arriving for one recording re-renders only the blocks drawn from it (decision 8), never the
 *   whole strip.
 * - **Own time.** The frame is the one inside the tile's own span, else the nearest in the clip,
 *   else the nearest in the file ({@link frameForTile}); the 24 frames decoded at open take part.
 * - **Decoded before it swaps (AC12).** A tile keeps the image it shows until the new one is
 *   decoded, so a finer frame replaces a coarse one with no blank in between.
 *
 * With the flag off none of this renders: the callers keep today's `img` map.
 */
import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { CoveredRange } from "../use-source-thumbnails";
import type { StoredFrame } from "../filmstrip-store";
import { pickFrame, type TimeRange } from "../filmstrip-frames";
import { getFilmstripStore } from "../filmstrip-service";
import {
  frameForTile,
  legacyFrames,
  mergeTileFrames,
  type FilmstripBinding,
} from "../filmstrip-targets";
import type { LayoutEntry } from "../timeline";
import type { ThumbnailTile } from "./timeline-geometry";

const NO_FRAMES: readonly StoredFrame[] = Object.freeze([]);
const noSubscribe = (): (() => void) => () => {};
const noFrames = (): readonly StoredFrame[] => NO_FRAMES;
const NO_SPANS: readonly TimeRange[] = Object.freeze([]);
const noSpans = (): readonly TimeRange[] => NO_SPANS;

/** The published frames of one file; re-renders only when THIS file's frames change. */
export function useFileFrames(fileKey: string | null): readonly StoredFrame[] {
  const subscribe = useCallback(
    (listener: () => void) =>
      fileKey ? getFilmstripStore().subscribe(fileKey, listener) : noSubscribe(),
    [fileKey],
  );
  const snapshot = useCallback(
    () => (fileKey ? getFilmstripStore().frames(fileKey) : NO_FRAMES),
    [fileKey],
  );
  return useSyncExternalStore(subscribe, snapshot, noFrames);
}

/** The stretches of one file the decoder found no frame for (Z1); re-renders when a new one arrives. */
export function useFileEmptySpans(fileKey: string | null): readonly TimeRange[] {
  const subscribe = useCallback(
    (listener: () => void) =>
      fileKey ? getFilmstripStore().subscribe(fileKey, listener) : noSubscribe(),
    [fileKey],
  );
  const snapshot = useCallback(
    () => (fileKey ? getFilmstripStore().emptySpans(fileKey) : NO_SPANS),
    [fileKey],
  );
  return useSyncExternalStore(subscribe, snapshot, noSpans);
}

/** One tile image that changes its `src` only once the new image is decoded (AC12). */
const FilmstripTileImage = memo(function FilmstripTileImage({
  url,
  timestamp,
  fallbackUrl,
  fallbackTimestamp,
  ownTime,
  spanStart,
  spanEnd,
  className,
  left,
  width,
}: {
  url: string;
  timestamp: number;
  /** The opening (legacy) frame to show when `url` cannot be decoded: its URL is never revoked. */
  fallbackUrl: string | undefined;
  fallbackTimestamp: number;
  /** True when `url` is the frame of the tile's own time. */
  ownTime: boolean;
  spanStart: number;
  spanEnd: number;
  className: string;
  left: number;
  width: number;
}): React.JSX.Element {
  const [shown, setShown] = useState({ url, timestamp });
  // What is on screen, readable from the effect without making it depend on (and re-run for) it.
  const shownUrlRef = useRef(shown.url);
  const show = useCallback((next: { url: string; timestamp: number }) => {
    shownUrlRef.current = next.url;
    setShown(next);
  }, []);

  useEffect(() => {
    if (url === shownUrlRef.current) {
      // Same image, maybe a different frame number after a re-pick: nothing to decode.
      return;
    }
    let cancelled = false;
    const next = new Image();
    next.src = url;
    const decoded = typeof next.decode === "function" ? next.decode() : Promise.resolve();
    decoded.then(
      () => {
        if (!cancelled) show({ url, timestamp });
      },
      () => {
        // The image could not be decoded: its URL was revoked after the store evicted it, and the
        // one on screen may be revoked too. Show the opening frame instead, once (Z5).
        if (!cancelled && fallbackUrl !== undefined && fallbackUrl !== shownUrlRef.current) {
          show({ url: fallbackUrl, timestamp: fallbackTimestamp });
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [url, timestamp, fallbackUrl, fallbackTimestamp, show]);

  return (
    <img
      src={shown.url}
      alt=""
      className={className}
      style={{ left: `${left * 100}%`, width: `${width * 100}%` }}
      draggable={false}
      data-filmstrip-frame={shown.timestamp.toFixed(3)}
      data-filmstrip-span={`${spanStart.toFixed(3)},${spanEnd.toFixed(3)}`}
      // AC1/AC2: the tile shows a frame of its own time. A verify scenario and the UI catalog read
      // it. A stand-in on screen while the frame decodes, or after it failed, is not.
      data-filmstrip-own={shown.url === url && ownTime}
    />
  );
});

export interface FilmstripTilesProps {
  tiles: readonly ThumbnailTile[];
  entry: Pick<LayoutEntry, "sourceStart" | "sourceEnd">;
  binding: FilmstripBinding;
  /** The frames decoded at open, as the lane reports them. */
  legacy: readonly { sourceTime: number; url: string }[];
  /** A webcam's footage, in the time `legacy` is reported in; a tile outside it stays empty. */
  covered?: CoveredRange | null;
  className: string;
}

/**
 * True when a render would draw the same tiles. The strip re-renders on every scroll frame with a
 * fresh `tiles` array and fresh `binding` and `entry` objects; the tiles are fully determined by
 * the count and the first and last tile, so comparing those skips the work (Z6).
 */
export function areFilmstripTilesEqual(a: FilmstripTilesProps, b: FilmstripTilesProps): boolean {
  if (a.className !== b.className || a.legacy !== b.legacy) return false;
  if (
    a.binding.fileKey !== b.binding.fileKey ||
    a.binding.fileOffset !== b.binding.fileOffset ||
    a.binding.legacyOffset !== b.binding.legacyOffset
  ) {
    return false;
  }
  if (a.entry.sourceStart !== b.entry.sourceStart || a.entry.sourceEnd !== b.entry.sourceEnd) {
    return false;
  }
  if ((a.covered ?? null) !== (b.covered ?? null)) {
    if (!a.covered || !b.covered) return false;
    if (a.covered.start !== b.covered.start || a.covered.end !== b.covered.end) return false;
  }
  if (a.tiles.length !== b.tiles.length) return false;
  const sameTile = (x: ThumbnailTile | undefined, y: ThumbnailTile | undefined): boolean =>
    x === y ||
    (x !== undefined &&
      y !== undefined &&
      x.left === y.left &&
      x.width === y.width &&
      x.sourceTime === y.sourceTime);
  return sameTile(a.tiles[0], b.tiles[0]) && sameTile(a.tiles.at(-1), b.tiles.at(-1));
}

function FilmstripTilesView({
  tiles,
  entry,
  binding,
  legacy,
  covered,
  className,
}: FilmstripTilesProps): React.JSX.Element {
  const stored = useFileFrames(binding.fileKey);
  const emptySpans = useFileEmptySpans(binding.fileKey);
  const opening = useMemo(
    () => legacyFrames(legacy, binding.legacyOffset),
    [legacy, binding.legacyOffset],
  );
  const frames = useMemo(() => mergeTileFrames(stored, opening), [stored, opening]);
  const coveredInFile = useMemo(
    () =>
      covered
        ? { start: covered.start - binding.legacyOffset, end: covered.end - binding.legacyOffset }
        : null,
    [covered, binding.legacyOffset],
  );
  return (
    <>
      {tiles.map((tile) => {
        const picked = frameForTile({
          frames,
          tile,
          entry,
          fileOffset: binding.fileOffset,
          covered: coveredInFile,
          emptySpans,
        });
        const fallback = picked
          ? pickFrame(opening, picked.span, {
              start: entry.sourceStart - binding.fileOffset,
              end: entry.sourceEnd - binding.fileOffset,
            })
          : null;
        return picked ? (
          <FilmstripTileImage
            key={tile.index}
            url={picked.frame.url}
            timestamp={picked.frame.timestamp}
            fallbackUrl={fallback?.url}
            fallbackTimestamp={fallback?.timestamp ?? picked.frame.timestamp}
            ownTime={picked.ownTime}
            spanStart={picked.span.start}
            spanEnd={picked.span.end}
            className={className}
            left={tile.left}
            width={tile.width}
          />
        ) : null;
      })}
    </>
  );
}

export const FilmstripTiles = memo(FilmstripTilesView, areFilmstripTilesEqual);
