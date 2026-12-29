import { describe, expect, it } from "vitest";
import type { StorageUsage } from "./types/cloud-storage";
import {
  buildSweepQueue,
  createSweepSession,
  duplicateCandidates,
  reconcileSweepQueue,
  skipMissingSweepItems,
  sweepBytesFreedNow,
  sweepBytesIn30Days,
  sweepBytesToUpload,
  sweepCounts,
  sweepDecisions,
  sweepHints,
  sweepProgress,
  sweepReducer,
  sweepUploadFit,
  type SweepAction,
  type SweepHistoryEntry,
  type SweepItem,
} from "./sweep-session";

const NOW = 1_700_000_000_000;
const DAY = 24 * 60 * 60 * 1000;

function item(overrides: Partial<SweepItem> = {}): SweepItem {
  return {
    assetId: "asset-a",
    localId: "a",
    kind: "recording",
    title: "A",
    createdAt: NOW - 60 * DAY,
    sizeBytes: 1000,
    availability: "local",
    favorite: false,
    sweepKeptUntil: null,
    readOnly: false,
    editorOpenedAt: null,
    derivedFromAssetId: null,
    evicted: false,
    transfer: { state: "idle" },
    inCloud: false,
    ...overrides,
  };
}

describe("Sweep queue", () => {
  it("filters by age, leaves out read-only, cloud-only, uploading, favourites and kept items, and orders oldest first", () => {
    const items = [
      item({ assetId: "old-local", createdAt: NOW - 100 * DAY }),
      item({ assetId: "both", availability: "local-and-cloud", createdAt: NOW - 40 * DAY }),
      item({ assetId: "recent", createdAt: NOW - 10 * DAY }),
      item({ assetId: "mid", createdAt: NOW - 31 * DAY }),
      item({ assetId: "readonly", readOnly: true, createdAt: NOW - 50 * DAY }),
      item({ assetId: "cloud", availability: "cloud", createdAt: NOW - 50 * DAY }),
      item({
        assetId: "uploading",
        transfer: { state: "uploading", direction: "upload" },
        createdAt: NOW - 50 * DAY,
      }),
      item({ assetId: "favourite", favorite: true, createdAt: NOW - 50 * DAY }),
      item({ assetId: "kept", sweepKeptUntil: NOW + DAY, createdAt: NOW - 50 * DAY }),
      item({ assetId: "kept-past", sweepKeptUntil: NOW - 1, createdAt: NOW - 50 * DAY }),
    ];
    expect(buildSweepQueue(items, { age: 30, now: NOW }).map((x) => x.assetId)).toEqual([
      "old-local",
      "kept-past",
      "both",
      "mid",
    ]);
    expect(buildSweepQueue(items, { age: 90, now: NOW }).map((x) => x.assetId)).toEqual([
      "old-local",
    ]);
    expect(
      buildSweepQueue([...items, item({ assetId: "120d", createdAt: NOW - 120 * DAY })], {
        age: 90,
        now: NOW,
      }).map((x) => x.assetId),
    ).toEqual(["120d", "old-local"]);
    expect(buildSweepQueue(items, { age: "all", now: NOW }).map((x) => x.assetId)).toEqual([
      "old-local",
      "kept-past",
      "both",
      "mid",
      "recent",
    ]);
  });

  it("keeps the snapshot order and skips items that disappeared meanwhile", () => {
    const snapshot = buildSweepQueue(
      [
        item({ assetId: "b", createdAt: NOW - 50 * DAY }),
        item({ assetId: "a", createdAt: NOW - 50 * DAY }),
        item({ assetId: "c", createdAt: NOW - 70 * DAY }),
      ],
      { age: 30, now: NOW },
    );
    expect(snapshot.map((x) => x.assetId)).toEqual(["c", "a", "b"]);
    const live = new Set(["a", "b", "newer"]);
    expect(reconcileSweepQueue(snapshot, live).map((x) => x.assetId)).toEqual(["a", "b"]);
    const session = createSweepSession(snapshot);
    const after = skipMissingSweepItems(session, live);
    expect(after.items.map((x) => x.assetId)).toEqual(["a", "b"]);
    expect(sweepProgress(after)).toEqual({ decided: 0, total: 2, fraction: 0 });
  });

  it("does not bring a missing card back when undoing Later after it disappeared", () => {
    let state = createSweepSession([item({ assetId: "a" }), item({ assetId: "b" })]);
    state = sweepReducer(state, "later").state;
    state = skipMissingSweepItems(state, new Set(["b"]));
    expect(state.items.map((x) => x.assetId)).toEqual(["b"]);
    const undone = sweepReducer(state, "undo");
    expect(undone.state.items.map((x) => x.assetId)).toEqual(["b"]);
  });
});

describe("Sweep reducer", () => {
  const queue = [
    item({ assetId: "a", createdAt: NOW - 60 * DAY }),
    item({ assetId: "b", createdAt: NOW - 50 * DAY }),
    item({ assetId: "c", createdAt: NOW - 40 * DAY }),
  ];

  function expectUndo(action: SweepAction, direction: SweepHistoryEntry["direction"]): void {
    const start = createSweepSession(queue);
    const after = sweepReducer(start, action);
    expect(after.ignored).toBe(false);
    expect(after.moved).toMatchObject({ action, direction, item: { assetId: "a" } });
    const undone = sweepReducer(after.state, "undo");
    expect(undone.moved).toMatchObject({ action, direction, item: { assetId: "a" } });
    expect(undone.state.items.map((x) => x.assetId)).toEqual(start.items.map((x) => x.assetId));
    expect(undone.state.history).toEqual([]);
    expect(sweepDecisions(undone.state)).toEqual([]);
  }

  it("supports every action with its undo and returns the direction it left by", () => {
    expectUndo("trash", "left");
    expectUndo("keep", "right");
    expectUndo("cloud", "up");
    expectUndo("favoriteOnly", "up");
    expectUndo("later", "down");
    expectUndo("deleteNow", "delete");
  });

  it("sends a card to the end once with Later; a second Later leaves it undecided", () => {
    let state = createSweepSession(queue);
    const first = sweepReducer(state, "later");
    state = first.state;
    expect(state.items.map((x) => x.assetId)).toEqual(["b", "c", "a"]);
    expect(sweepDecisions(state)).toEqual([]);
    state = sweepReducer(state, "keep").state;
    state = sweepReducer(state, "trash").state;
    expect(state.items.map((x) => x.assetId)).toEqual(["a"]);
    const second = sweepReducer(state, "later");
    expect(second.ignored).toBe(true);
    expect(second.state.items.map((x) => x.assetId)).toEqual(["a"]);
    expect(sweepDecisions(second.state)).toEqual([
      { assetId: "b", action: "keep" },
      { assetId: "c", action: "trash" },
    ]);
  });

  it("counts each action and sums bytes freed now, in 30 days and to upload", () => {
    let state = createSweepSession([
      item({ assetId: "t", sizeBytes: 100 }),
      item({ assetId: "d", sizeBytes: 200 }),
      item({ assetId: "c", sizeBytes: 400, availability: "local-and-cloud", inCloud: true }),
      item({ assetId: "f", sizeBytes: 800 }),
      item({ assetId: "k", sizeBytes: 1600 }),
      item({ assetId: "l", sizeBytes: 3200 }),
    ]);
    state = sweepReducer(state, "trash").state;
    state = sweepReducer(state, "deleteNow").state;
    state = sweepReducer(state, "cloud").state;
    state = sweepReducer(state, "favoriteOnly").state;
    state = sweepReducer(state, "keep").state;
    state = sweepReducer(state, "later").state;
    expect(sweepCounts(state)).toEqual({
      trash: 1,
      keep: 1,
      cloud: 1,
      favoriteOnly: 1,
      deleteNow: 1,
    });
    expect(sweepBytesFreedNow(state)).toBe(200);
    expect(sweepBytesIn30Days(state)).toBe(100);
    expect(sweepBytesToUpload(state)).toBe(0);
    expect(sweepProgress(state)).toEqual({ decided: 5, total: 6, fraction: 5 / 6 });
    expect(sweepDecisions(state)).not.toContainEqual({ assetId: "l", action: "later" });
  });

  it("counts a cloud action on a local-only item as bytes to upload", () => {
    let state = createSweepSession([item({ assetId: "c", sizeBytes: 400 })]);
    state = sweepReducer(state, "cloud").state;
    expect(sweepBytesToUpload(state)).toBe(400);
  });
});

describe("Sweep hints", () => {
  it("marks never opened, the biggest file and sources that have an export", () => {
    const items = [
      item({ assetId: "small", sizeBytes: 100, editorOpenedAt: NOW }),
      item({ assetId: "big", sizeBytes: 900 }),
      item({ assetId: "export", sizeBytes: 50, derivedFromAssetId: "big", editorOpenedAt: NOW }),
    ];
    const hints = sweepHints(items);
    expect(hints.get("small")).toBeUndefined();
    expect(hints.get("big")).toEqual(["neverOpened", "biggestFile", "alreadyExported"]);
    expect(hints.get("export")).toBeUndefined();
    expect(sweepHints(items, { exportedAssetIds: new Set(["export"]) }).get("export")).toEqual([
      "alreadyExported",
    ]);
  });

  it("reports possible duplicates only when two same kind and exact size share a sha256", () => {
    const items = [
      item({ assetId: "one", sizeBytes: 500 }),
      item({ assetId: "two", sizeBytes: 500 }),
      item({ assetId: "other-size", sizeBytes: 501 }),
      item({ assetId: "other-kind", kind: "screenshot", sizeBytes: 500 }),
    ];
    expect(duplicateCandidates(items).map((x) => x.assetId)).toEqual(["one", "two"]);
    expect(sweepHints(items).get("one") ?? []).not.toContain("possibleDuplicate");
    const same = new Map([
      ["one", "hash-a"],
      ["two", "hash-a"],
      ["other-size", "hash-a"],
      ["other-kind", "hash-a"],
    ]);
    const hints = sweepHints(items, { hashes: same });
    expect(hints.get("one")).toContain("possibleDuplicate");
    expect(hints.get("two")).toContain("possibleDuplicate");
    expect(hints.get("other-size") ?? []).not.toContain("possibleDuplicate");
    expect(hints.get("other-kind") ?? []).not.toContain("possibleDuplicate");
    const different = new Map([
      ["one", "hash-a"],
      ["two", "hash-b"],
    ]);
    expect(sweepHints(items, { hashes: different }).get("one") ?? []).not.toContain(
      "possibleDuplicate",
    );
  });

  it("skips zero, negative and non-finite sizes as duplicate candidates", () => {
    const items = [
      item({ assetId: "zero-a", sizeBytes: 0 }),
      item({ assetId: "zero-b", sizeBytes: 0 }),
      item({ assetId: "neg-a", sizeBytes: -1 }),
      item({ assetId: "neg-b", sizeBytes: -1 }),
      item({ assetId: "nan-a", sizeBytes: Number.NaN }),
      item({ assetId: "nan-b", sizeBytes: Number.NaN }),
    ];
    expect(duplicateCandidates(items)).toEqual([]);
  });

  it("never offers or hashes an evicted file", () => {
    const items = [
      item({ assetId: "one", sizeBytes: 500, evicted: true }),
      item({ assetId: "two", sizeBytes: 500 }),
      item({ assetId: "five", sizeBytes: 500 }),
      item({ assetId: "three", sizeBytes: 600, evicted: true }),
      item({ assetId: "four", sizeBytes: 600 }),
    ];
    expect(duplicateCandidates(items).map((x) => x.assetId)).toEqual(["two", "five"]);
    const hashes = new Map([
      ["one", "same"],
      ["two", "same"],
      ["five", "same"],
      ["three", "same"],
      ["four", "same"],
    ]);
    const hints = sweepHints(items, { hashes });
    expect(hints.get("one") ?? []).not.toContain("possibleDuplicate");
    expect(hints.get("two")).toContain("possibleDuplicate");
    expect(hints.get("five")).toContain("possibleDuplicate");
    expect(hints.get("three") ?? []).not.toContain("possibleDuplicate");
    expect(hints.get("four") ?? []).not.toContain("possibleDuplicate");
  });
});

describe("Sweep session quota", () => {
  const usage = (overrides: Partial<StorageUsage> = {}): StorageUsage => ({
    capacityBytes: 1000,
    usedBytes: 0,
    reservedBytes: 0,
    availableBytes: 1000,
    pendingUploads: 0,
    uploadsEnabled: true,
    cloudUploads: true,
    ...overrides,
  });

  it("counts every upload already decided so the sixth video cannot pass what the first five used", () => {
    const firstFive = Array.from({ length: 5 }, () => ({
      kind: "recording" as const,
      fileSizeBytes: 100,
    }));
    const sixth = { kind: "recording" as const, fileSizeBytes: 600 };
    expect(sweepUploadFit(sixth, usage(), [])).toEqual({ kind: "fits" });
    expect(sweepUploadFit(sixth, usage(), firstFive)).toEqual({
      kind: "over-quota",
      missingBytes: 100,
    });
    const fitting = { kind: "recording" as const, fileSizeBytes: 500 };
    expect(sweepUploadFit(fitting, usage(), firstFive)).toEqual({ kind: "fits" });
  });

  it("keeps the per-kind cap and unknown usage answers", () => {
    expect(
      sweepUploadFit({ kind: "recording", fileSizeBytes: 1_000_000_001 }, usage(), []),
    ).toEqual({ kind: "too-big" });
    expect(sweepUploadFit({ kind: "recording", fileSizeBytes: 100 }, null, [])).toEqual({
      kind: "unknown",
    });
  });
});
