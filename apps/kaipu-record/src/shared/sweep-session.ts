/**
 * Sweep session logic (features/library-sweep.md): queue snapshot, pure reducer with undo,
 * selectors, hints and the session upload quota. No DOM, no Node, no workspace values.
 */
import { uploadFit, type UploadFit, type UploadFitItem } from "./cloud-transfers-selectors";
import type { StorageUsage } from "./types/cloud-storage";
import type { Availability, TransferState } from "./types/library-item";
import type { SweepApplyAction, SweepApplyDecision } from "./types/library-sweep";

const DAY_MS = 24 * 60 * 60 * 1000;

/** 30, 90 days or every age (D5: default 30+). */
export type SweepAgeFilter = 30 | 90 | "all";

export type SweepAction = SweepApplyAction | "later";
export type SweepDirection = "left" | "right" | "up" | "down" | "delete";

export const SWEEP_DIRECTION: Readonly<Record<SweepAction, SweepDirection>> = {
  trash: "left",
  keep: "right",
  cloud: "up",
  favoriteOnly: "up",
  later: "down",
  deleteNow: "delete",
};

/** The snapshot main/renderer keeps per card; refreshed lists never reorder it. */
export interface SweepItem {
  assetId: string;
  localId: string;
  kind: "recording" | "screenshot" | "gif";
  title: string;
  createdAt: number;
  sizeBytes: number;
  availability: Availability;
  favorite: boolean;
  sweepKeptUntil: number | null;
  readOnly: boolean;
  editorOpenedAt: number | null;
  derivedFromAssetId: string | null;
  evicted: boolean;
  transfer: { state: TransferState; direction?: "upload" | "download" };
  inCloud: boolean;
}

const UPLOAD_BUSY = new Set<TransferState>([
  "queued",
  "preparing",
  "uploading",
  "verifying",
  "paused-offline",
  "paused-auth",
  "interrupted",
  "cancelling",
]);

function busyUploading(transfer: SweepItem["transfer"]): boolean {
  if (transfer.state === "idle" || transfer.state === "failed" || transfer.state === "deleting") {
    return false;
  }
  if (transfer.direction === "download") return false;
  return UPLOAD_BUSY.has(transfer.state);
}

/** Which items enter Sweep, oldest first (queue snapshot at open). */
export function buildSweepQueue(
  items: readonly SweepItem[],
  options: { age: SweepAgeFilter; now: number },
): SweepItem[] {
  const cutoff = options.age === "all" ? null : options.now - options.age * DAY_MS;
  return items
    .filter((item) => {
      if (item.readOnly) return false;
      if (item.availability !== "local" && item.availability !== "local-and-cloud") return false;
      if (busyUploading(item.transfer)) return false;
      if (item.favorite) return false;
      if (item.sweepKeptUntil !== null && item.sweepKeptUntil > options.now) return false;
      if (cutoff !== null && item.createdAt > cutoff) return false;
      return true;
    })
    .sort((a, b) => a.createdAt - b.createdAt || a.assetId.localeCompare(b.assetId));
}

/** Drop items that disappeared since the snapshot, keeping the snapshot's order. */
export function reconcileSweepQueue(
  snapshot: readonly SweepItem[],
  liveAssetIds: ReadonlySet<string>,
): SweepItem[] {
  return snapshot.filter((item) => liveAssetIds.has(item.assetId));
}

export interface SweepHistoryEntry {
  item: SweepItem;
  action: SweepAction;
  direction: SweepDirection;
  /** Position in the queue before the card left, so Undo puts it back in order. */
  index: number;
}

export interface SweepSessionState {
  items: SweepItem[];
  history: SweepHistoryEntry[];
  laterOnce: string[];
  /** Cards in the session (decided + still waiting); skipped/disappeared ones leave it. */
  total: number;
}

export function createSweepSession(queue: readonly SweepItem[]): SweepSessionState {
  return { items: [...queue], history: [], laterOnce: [], total: queue.length };
}

export type SweepReducerAction = SweepAction | "undo";

export interface SweepReducerResult {
  state: SweepSessionState;
  /** The card that left (decision/later) or came back (undo), with its direction. */
  moved: SweepHistoryEntry | null;
  /** Suppose an action was ignored: empty queue, or a second Later on the same card. */
  ignored: boolean;
}

function decide(state: SweepSessionState, action: SweepApplyAction): SweepReducerResult {
  const item = state.items[0];
  if (!item) return { state, moved: null, ignored: true };
  const entry: SweepHistoryEntry = {
    item,
    action,
    direction: SWEEP_DIRECTION[action],
    index: 0,
  };
  return {
    state: {
      ...state,
      items: state.items.slice(1),
      history: [...state.history, entry],
    },
    moved: entry,
    ignored: false,
  };
}

function later(state: SweepSessionState): SweepReducerResult {
  const item = state.items[0];
  if (!item) return { state, moved: null, ignored: true };
  // A card goes to the end once; pressing Later again leaves it at the front, undecided.
  if (state.laterOnce.includes(item.assetId)) return { state, moved: null, ignored: true };
  const entry: SweepHistoryEntry = {
    item,
    action: "later",
    direction: "down",
    index: 0,
  };
  return {
    state: {
      ...state,
      items: [...state.items.slice(1), item],
      history: [...state.history, entry],
      laterOnce: [...state.laterOnce, item.assetId],
    },
    moved: entry,
    ignored: false,
  };
}

function undo(state: SweepSessionState): SweepReducerResult {
  const entry = state.history[state.history.length - 1];
  if (!entry) return { state, moved: null, ignored: true };
  const rest = state.history.slice(0, -1);
  const items = state.items.filter((item) => item.assetId !== entry.item.assetId);
  const index = Math.min(entry.index, items.length);
  const restored = [...items.slice(0, index), entry.item, ...items.slice(index)];
  return {
    state: {
      ...state,
      items: restored,
      history: rest,
      laterOnce:
        entry.action === "later"
          ? state.laterOnce.filter((id) => id !== entry.item.assetId)
          : state.laterOnce,
    },
    moved: entry,
    ignored: false,
  };
}

/** Pure reducer for every card action and Undo. */
export function sweepReducer(
  state: SweepSessionState,
  action: SweepReducerAction,
): SweepReducerResult {
  if (action === "undo") return undo(state);
  if (action === "later") return later(state);
  return decide(state, action);
}

export function skipMissingSweepItems(
  state: SweepSessionState,
  liveAssetIds: ReadonlySet<string>,
): SweepSessionState {
  const items = reconcileSweepQueue(state.items, liveAssetIds);
  if (items.length === state.items.length) return state;
  const decisions = state.history.filter((entry) => entry.action !== "later").length;
  return { ...state, items, total: decisions + items.length };
}

export type SweepCounts = Record<SweepApplyAction, number>;

export function sweepDecisions(state: SweepSessionState): SweepApplyDecision[] {
  const out: SweepApplyDecision[] = [];
  for (const entry of state.history) {
    if (entry.action === "later") continue;
    out.push({ assetId: entry.item.assetId, action: entry.action });
  }
  return out;
}

export function sweepCounts(state: SweepSessionState): SweepCounts {
  const counts: SweepCounts = {
    trash: 0,
    keep: 0,
    cloud: 0,
    favoriteOnly: 0,
    deleteNow: 0,
  };
  for (const entry of state.history) {
    if (entry.action === "later") continue;
    counts[entry.action] += 1;
  }
  return counts;
}

/** Bytes really deleted now by this session (Delete now only; D10). */
export function sweepBytesFreedNow(state: SweepSessionState): number {
  return state.history.reduce(
    (sum, entry) => (entry.action === "deleteNow" ? sum + entry.item.sizeBytes : sum),
    0,
  );
}

/** Bytes that leave the disk when the 30-day Trash retention ends. */
export function sweepBytesIn30Days(state: SweepSessionState): number {
  return state.history.reduce(
    (sum, entry) => (entry.action === "trash" ? sum + entry.item.sizeBytes : sum),
    0,
  );
}

/** Bytes this session will upload (not items that were already in the cloud). */
export function sweepBytesToUpload(state: SweepSessionState): number {
  return state.history.reduce(
    (sum, entry) =>
      entry.action === "cloud" && !entry.item.inCloud ? sum + entry.item.sizeBytes : sum,
    0,
  );
}

export interface SweepProgress {
  decided: number;
  total: number;
  fraction: number;
}

export function sweepProgress(state: SweepSessionState): SweepProgress {
  const decided = state.history.filter((entry) => entry.action !== "later").length;
  const total = Math.max(state.total, decided);
  return { decided, total, fraction: total === 0 ? 0 : decided / total };
}

export interface SweepSummary {
  counts: SweepCounts;
  bytesFreedNow: number;
  bytesIn30Days: number;
  bytesToUpload: number;
  progress: SweepProgress;
}

export function sweepSummary(state: SweepSessionState): SweepSummary {
  return {
    counts: sweepCounts(state),
    bytesFreedNow: sweepBytesFreedNow(state),
    bytesIn30Days: sweepBytesIn30Days(state),
    bytesToUpload: sweepBytesToUpload(state),
    progress: sweepProgress(state),
  };
}

/** Session upload quota: counts every upload already decided, not one check per item. */
export function sweepUploadFit(
  item: UploadFitItem,
  usage: StorageUsage | null,
  decidedUploads: readonly UploadFitItem[] = [],
): UploadFit {
  if (!usage) return uploadFit(item, null);
  const planned = decidedUploads.reduce(
    (sum, plannedItem) =>
      Number.isFinite(plannedItem.fileSizeBytes) && plannedItem.fileSizeBytes > 0
        ? sum + plannedItem.fileSizeBytes
        : sum,
    0,
  );
  return uploadFit(item, { ...usage, usedBytes: usage.usedBytes + planned });
}

export type SweepHint = "neverOpened" | "biggestFile" | "alreadyExported" | "possibleDuplicate";

export interface SweepHintItem {
  assetId: string;
  kind: "recording" | "screenshot" | "gif";
  sizeBytes: number;
  editorOpenedAt: number | null;
  derivedFromAssetId: string | null;
  evicted?: boolean | "media" | "thumbnail";
}

function isEvicted(item: Pick<SweepHintItem, "evicted">): boolean {
  return item.evicted !== undefined && item.evicted !== false;
}

/** Items worth hashing: same kind and exact byte size, never an evicted file. */
export function duplicateCandidates<T extends SweepHintItem>(items: readonly T[]): T[] {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    if (isEvicted(item)) continue;
    const key = `${item.kind}:${item.sizeBytes}`;
    const list = groups.get(key) ?? [];
    list.push(item);
    groups.set(key, list);
  }
  const out: T[] = [];
  for (const group of groups.values()) {
    if (group.length >= 2) out.push(...group);
  }
  return out;
}

/** Pure hints: no hash in `hashes` means no duplicate hint. */
export function sweepHints(
  items: readonly SweepHintItem[],
  options: {
    exportedAssetIds?: ReadonlySet<string>;
    hashes?: ReadonlyMap<string, string>;
  } = {},
): Map<string, SweepHint[]> {
  const hints = new Map<string, SweepHint[]>();
  const add = (assetId: string, hint: SweepHint): void => {
    const list = hints.get(assetId) ?? [];
    if (!list.includes(hint)) list.push(hint);
    hints.set(assetId, list);
  };
  let maxSize = 0;
  for (const item of items) {
    if (item.editorOpenedAt === null) add(item.assetId, "neverOpened");
    if (item.sizeBytes > maxSize) maxSize = item.sizeBytes;
  }
  if (maxSize > 0) {
    for (const item of items) {
      if (item.sizeBytes === maxSize) add(item.assetId, "biggestFile");
    }
  }
  const exported = options.exportedAssetIds
    ? new Set(options.exportedAssetIds)
    : new Set(
        items
          .map((item) => item.derivedFromAssetId)
          .filter((id): id is string => typeof id === "string" && id.length > 0),
      );
  for (const item of items) {
    if (exported.has(item.assetId)) add(item.assetId, "alreadyExported");
  }
  const hashes = options.hashes;
  if (hashes && hashes.size > 0) {
    const groups = new Map<string, SweepHintItem[]>();
    for (const item of items) {
      if (isEvicted(item)) continue;
      if (!hashes.has(item.assetId)) continue;
      const key = `${item.kind}:${item.sizeBytes}`;
      const list = groups.get(key) ?? [];
      list.push(item);
      groups.set(key, list);
    }
    for (const group of groups.values()) {
      if (group.length < 2) continue;
      const byHash = new Map<string, string[]>();
      for (const item of group) {
        const hash = hashes.get(item.assetId);
        if (!hash) continue;
        const ids = byHash.get(hash) ?? [];
        ids.push(item.assetId);
        byHash.set(hash, ids);
      }
      for (const ids of byHash.values()) {
        if (ids.length < 2) continue;
        for (const id of ids) add(id, "possibleDuplicate");
      }
    }
  }
  return hints;
}
