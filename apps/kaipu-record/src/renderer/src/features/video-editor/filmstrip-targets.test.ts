import { describe, expect, it } from "vitest";
import {
  buildFilmstripTargets,
  frameForTile,
  legacyFrames,
  mergeTileFrames,
  tileSpanInFile,
} from "./filmstrip-targets";
import type { ThumbnailTile } from "./components/timeline-geometry";
import type { LayoutEntry } from "./timeline";

const clip = (over: Partial<LayoutEntry> = {}): LayoutEntry => ({
  itemId: "c1",
  kind: "clip",
  timelineStart: 0,
  timelineEnd: 100,
  sourceStart: 0,
  sourceEnd: 100,
  ...over,
});

/** A tile of a 100 s clip cut in 10: tile 3 is [30, 40) with its centre at 35. */
const tile = (index: number, count = 10, entry = clip()): ThumbnailTile => ({
  index,
  left: index / count,
  width: 1 / count,
  sourceTime: entry.sourceStart + ((index + 0.5) / count) * (entry.sourceEnd - entry.sourceStart),
});

describe("buildFilmstripTargets", () => {
  it("lists the clips of each file in the controller's shape, skipping slides and files with no clip", () => {
    const targets = buildFilmstripTargets([
      {
        binding: { fileKey: "kaipu-media://a", fileOffset: 0, legacyOffset: 0 },
        duration: 100,
        entries: [clip(), { ...clip({ itemId: "s1" }), kind: "slide" }],
        legacy: [
          { sourceTime: 20, url: "blob:l2" },
          { sourceTime: 10, url: "blob:l1" },
        ],
      },
      {
        binding: { fileKey: "kaipu-media://b", fileOffset: 0, legacyOffset: 0 },
        duration: 50,
        entries: [{ ...clip({ itemId: "s2" }), kind: "slide" }],
        legacy: [],
      },
    ]);
    expect(targets).toHaveLength(1);
    expect(targets[0].fileKey).toBe("kaipu-media://a");
    expect(targets[0].clips).toEqual([
      { timelineStart: 0, timelineEnd: 100, sourceStart: 0, sourceEnd: 100 },
    ]);
    expect(targets[0].legacy.map((f) => f.timestamp)).toEqual([10, 20]);
  });

  it("moves a webcam's legacy frames from source time into the file's own time", () => {
    expect(legacyFrames([{ sourceTime: 12, url: "x" }], 2)).toEqual([{ timestamp: 10, url: "x" }]);
  });
});

describe("mergeTileFrames", () => {
  it("interleaves store and legacy frames by timestamp and keeps the store's on a tie", () => {
    const merged = mergeTileFrames(
      [
        { timestamp: 5, bytes: 1, data: "s5" },
        { timestamp: 9, bytes: 1, data: "s9" },
      ],
      [
        { timestamp: 1, url: "l1" },
        { timestamp: 5, url: "l5" },
        { timestamp: 12, url: "l12" },
      ],
    );
    expect(merged.map((f) => f.url)).toEqual(["l1", "s5", "l5", "s9", "l12"]);
  });
});

describe("frameForTile", () => {
  const frames = [
    { timestamp: 2, url: "far" },
    { timestamp: 33, url: "inside" },
    { timestamp: 71, url: "other" },
  ];

  it("AC1: picks a frame inside the tile's own span, not the nearest one far away", () => {
    const picked = frameForTile({ frames, tile: tile(3), entry: clip(), fileOffset: 0 });
    expect(picked?.frame.url).toBe("inside");
    expect(picked!.span).toEqual({ start: 30, end: 40 });
  });

  it("reads the file's own time through the offset (AC2: the webcam's start offset)", () => {
    // The webcam file starts 5 s after the screen: its frame at 33 is the source's 38.
    const entry = clip();
    const picked = frameForTile({ frames, tile: tile(3, 10, entry), entry, fileOffset: 5 });
    // Tile 3 is source [30, 40) = file [25, 35): the frame at 33 is inside it.
    expect(picked!.span).toEqual({ start: 25, end: 35 });
    expect(picked?.frame.url).toBe("inside");
    // Read with no offset, the same tile is [30, 40) and the frame at 33 is inside it too, so
    // only the span tells the two apart: the offset moved it.
    const unshifted = frameForTile({ frames, tile: tile(3, 10, entry), entry, fileOffset: 0 });
    expect(unshifted!.span).toEqual({ start: 30, end: 40 });
  });

  it("AC4: never takes a frame from outside the clip while one inside exists", () => {
    const entry = clip({ sourceStart: 60, sourceEnd: 80 });
    const picked = frameForTile({ frames, tile: tile(0, 2, entry), entry, fileOffset: 0 });
    expect(picked?.frame.url).toBe("other");
  });

  it("AC4: is never empty while the file has any frame", () => {
    const entry = clip({ sourceStart: 10, sourceEnd: 20 });
    expect(frameForTile({ frames, tile: tile(0, 1, entry), entry, fileOffset: 0 })).not.toBeNull();
    expect(frameForTile({ frames: [], tile: tile(0), entry: clip(), fileOffset: 0 })).toBeNull();
  });

  it("stays empty for a tile outside the footage the file covers", () => {
    const covered = { start: 0, end: 20 };
    expect(
      frameForTile({ frames, tile: tile(3), entry: clip(), fileOffset: 0, covered }),
    ).toBeNull();
    expect(
      frameForTile({ frames, tile: tile(1), entry: clip(), fileOffset: 0, covered })?.frame.url,
    ).toBe("far");
  });

  it("Z1: ownTime is true for a frame inside the span, false for one outside it", () => {
    const entry = clip({ sourceStart: 0, sourceEnd: 100 });
    const own = frameForTile({
      frames: [{ timestamp: 33, url: "in" }],
      tile: tile(3),
      entry,
      fileOffset: 0,
    });
    expect(own).toMatchObject({ span: { start: 30, end: 40 }, ownTime: true });
    const other = frameForTile({
      frames: [{ timestamp: 80, url: "far" }],
      tile: tile(3),
      entry,
      fileOffset: 0,
    });
    expect(other?.ownTime).toBe(false);
  });

  it("Z1: a frame at or before a span the decoder reported empty counts as its own time", () => {
    // A 20x tile of [9.74, 9.76) on 30 fps holds no frame: the displayed one is the one before it.
    const entry = clip({ sourceStart: 0, sourceEnd: 20 });
    const narrow = {
      index: 0,
      left: 0,
      width: 0.001,
      sourceTime: 9.75,
    };
    const frames = [
      { timestamp: 9.733, url: "before" },
      { timestamp: 9.8, url: "after" },
    ];
    const without = frameForTile({ frames, tile: narrow, entry, fileOffset: 0 });
    expect(without).toMatchObject({ frame: { url: "before" }, ownTime: false });
    const span = without!.span;
    const withEmpty = frameForTile({
      frames,
      tile: narrow,
      entry,
      fileOffset: 0,
      emptySpans: [{ start: span.start - 0.001, end: span.end + 0.001 }],
    });
    expect(withEmpty).toMatchObject({ frame: { url: "before" }, ownTime: true });
    // A frame AFTER the empty span is not the displayed one, so it is not own time.
    const later = frameForTile({
      frames: [{ timestamp: 9.8, url: "after" }],
      tile: narrow,
      entry,
      fileOffset: 0,
      emptySpans: [{ start: span.start - 0.001, end: span.end + 0.001 }],
    });
    expect(later?.ownTime).toBe(false);
  });

  it("Z1: ownTime survives float noise, a clamped last slot and a touching neighbour", () => {
    const entry = clip({ sourceStart: 0, sourceEnd: 20 });
    const narrow = { index: 0, left: 0, width: 0.001, sourceTime: 9.75 };
    const frames = [{ timestamp: 9.733, url: "before" }];
    const span = frameForTile({ frames, tile: narrow, entry, fileOffset: 0 })!.span;
    // The planner's slot is the same interval to within an ulp or two, not bit-identical.
    const slot = { start: span.start + 1e-12, end: span.end - 1e-12 };
    expect(
      frameForTile({ frames, tile: narrow, entry, fileOffset: 0, emptySpans: [slot] })?.ownTime,
    ).toBe(true);
    // The last slot is clamped to the file's end while the tile's span runs past it.
    const clamped = { start: span.start, end: span.end - 0.005 };
    expect(
      frameForTile({ frames, tile: narrow, entry, fileOffset: 0, emptySpans: [clamped] })?.ownTime,
    ).toBe(true);
    // A neighbouring slot that only touches the tile does not make it empty.
    const neighbour = { start: span.end, end: span.end + 0.02 };
    expect(
      frameForTile({ frames, tile: narrow, entry, fileOffset: 0, emptySpans: [neighbour] })
        ?.ownTime,
    ).toBe(false);
  });

  it("tileSpanInFile is the tile's stretch of the clip around its centre", () => {
    const entry = clip({ sourceStart: 100, sourceEnd: 200 });
    expect(tileSpanInFile(tile(0, 4, entry), entry, 100)).toEqual({ start: 0, end: 25 });
  });
});
