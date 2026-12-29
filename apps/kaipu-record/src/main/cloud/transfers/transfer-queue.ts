/**
 * Pure transfer state machine: one upload lane and one download lane, the automatic retry
 * policy, offline/auth pauses and the item hold. No timers, files or network here: the service
 * injects the clock and drives the runner; tests drive it directly.
 */
import type {
  TransferView,
  TransferDirection,
  TransferErrorKind,
} from "@shared/types/cloud-transfers";
import type { TransferState } from "@shared/types/library-item";

export type TransferStateWithoutIdle = Exclude<TransferState, "idle">;

export interface PersistedTransfer {
  transferId: string;
  direction: TransferDirection;
  assetId: string;
  /** Vault id for uploads; final id for finished downloads. */
  localId: string | null;
  workspaceId: string;
  state: TransferStateWithoutIdle;
  /** Upload only; persisted before createUploadIntent. */
  intentKey: string | null;
  /** Once the intent answered. */
  revisionId: string | null;
  /** Automatic retries already scheduled. */
  attempts: number;
  bytesTotal: number | null;
  /** Memory-only while in flight; null after a reload. */
  bytesDone: number | null;
  error: TransferErrorKind | null;
  missingBytes: number | null;
  createdAt: number;
  updatedAt: number;
}

export const MAX_AUTOMATIC_RETRIES = 3;
export const RETRY_BACKOFF_MS = [2_000, 8_000, 30_000] as const;

/** ±20 % jitter on a fixed backoff; `random` is a uniform roll in [0, 1). */
export function retryBackoffMs(index: number, random: number): number {
  const base = RETRY_BACKOFF_MS[Math.min(index, RETRY_BACKOFF_MS.length - 1)]!;
  return Math.round(base * (1 + (random * 2 - 1) * 0.2));
}

export interface NewUploadTransfer {
  transferId: string;
  assetId: string;
  localId: string | null;
  workspaceId: string;
  createdAt?: number;
}

export interface TransferQueueDeps {
  now(): number;
  /** Uniform roll in [0, 1); pinned to 0.5 (no jitter) by default. */
  random?: () => number;
  onChange?: () => void;
}

const UPLOAD_LANE_ACTIVE: ReadonlySet<TransferStateWithoutIdle> = new Set([
  "preparing",
  "uploading",
  "verifying",
  "cancelling",
]);
const DOWNLOAD_LANE_ACTIVE: ReadonlySet<TransferStateWithoutIdle> = new Set([
  "downloading",
  "cancelling",
  "verifying",
]);

export class TransferQueue {
  private readonly transfers: PersistedTransfer[];
  /** Not persisted: a restart retries immediately instead of serving the old backoff. */
  private readonly retryAt = new Map<string, number>();

  constructor(
    initial: readonly PersistedTransfer[],
    private readonly deps: TransferQueueDeps,
  ) {
    this.transfers = initial.map((transfer) => ({ ...transfer }));
  }

  private now(): number {
    return this.deps.now();
  }

  private random(): number {
    return this.deps.random?.() ?? 0.5;
  }

  private changed(): void {
    this.deps.onChange?.();
  }

  list(): readonly PersistedTransfer[] {
    return this.transfers;
  }

  get(transferId: string): PersistedTransfer | null {
    return this.transfers.find((transfer) => transfer.transferId === transferId) ?? null;
  }

  /** The newest upload transfer for an asset (compose-library and the panel). */
  transferForAsset(assetId: string): PersistedTransfer | null {
    let found: PersistedTransfer | null = null;
    for (const transfer of this.transfers) {
      if (transfer.assetId !== assetId) continue;
      if (!found || transfer.updatedAt >= found.updatedAt) found = transfer;
    }
    return found;
  }

  hasUploadFor(assetId: string): PersistedTransfer | null {
    return (
      this.transfers.find(
        (transfer) => transfer.direction === "upload" && transfer.assetId === assetId,
      ) ?? null
    );
  }

  /** The hold Trash, move and rename ask about: any upload of this item still in the queue. */
  isUploading(workspaceId: string, id: string, assetId: string): boolean {
    return this.transfers.some(
      (transfer) =>
        transfer.direction === "upload" &&
        transfer.workspaceId === workspaceId &&
        (transfer.assetId === assetId || (transfer.localId !== null && transfer.localId === id)),
    );
  }

  addUpload(input: NewUploadTransfer): PersistedTransfer {
    const at = input.createdAt ?? this.now();
    const transfer: PersistedTransfer = {
      transferId: input.transferId,
      direction: "upload",
      assetId: input.assetId,
      localId: input.localId,
      workspaceId: input.workspaceId,
      state: "queued",
      intentKey: null,
      revisionId: null,
      attempts: 0,
      bytesTotal: null,
      bytesDone: null,
      error: null,
      missingBytes: null,
      createdAt: at,
      updatedAt: at,
    };
    this.transfers.push(transfer);
    this.changed();
    return transfer;
  }

  remove(transferId: string): PersistedTransfer | null {
    const index = this.transfers.findIndex((transfer) => transfer.transferId === transferId);
    if (index < 0) return null;
    const [removed] = this.transfers.splice(index, 1);
    this.retryAt.delete(transferId);
    this.changed();
    return removed ?? null;
  }

  private update(
    transferId: string,
    patch: Partial<PersistedTransfer>,
    emit = true,
  ): PersistedTransfer | null {
    const transfer = this.get(transferId);
    if (!transfer) return null;
    Object.assign(transfer, patch, { updatedAt: this.now() });
    if (emit) this.changed();
    return transfer;
  }

  beginPreparing(transferId: string): boolean {
    const transfer = this.get(transferId);
    if (!transfer) return false;
    this.retryAt.delete(transferId);
    this.update(transferId, {
      state: "preparing",
      bytesDone: null,
      error: null,
      missingBytes: null,
    });
    return true;
  }

  setIntentKey(transferId: string, intentKey: string): boolean {
    return (
      this.update(transferId, {
        intentKey,
      }) !== null
    );
  }

  setRevisionId(transferId: string, revisionId: string | null): boolean {
    return this.update(transferId, { revisionId }) !== null;
  }

  setUploading(transferId: string, totalBytes: number): boolean {
    return (
      this.update(transferId, {
        state: "uploading",
        bytesTotal: totalBytes,
        bytesDone: 0,
        error: null,
        missingBytes: null,
      }) !== null
    );
  }

  setProgress(transferId: string, sentBytes: number, notify = true): boolean {
    const transfer = this.get(transferId);
    if (!transfer) return false;
    const capped =
      transfer.bytesTotal !== null ? Math.min(sentBytes, transfer.bytesTotal) : sentBytes;
    return this.update(transferId, { bytesDone: capped }, notify) !== null;
  }

  beginVerifying(transferId: string): boolean {
    return this.update(transferId, { state: "verifying", bytesDone: null }) !== null;
  }

  beginDownloading(transferId: string, totalBytes: number): boolean {
    return (
      this.update(transferId, {
        state: "downloading",
        bytesTotal: totalBytes,
        bytesDone: 0,
        error: null,
        missingBytes: null,
      }) !== null
    );
  }

  markCancelling(transferId: string): boolean {
    return (
      this.update(transferId, {
        state: "cancelling",
        bytesDone: null,
      }) !== null
    );
  }

  /**
   * One failed attempt. Retryable errors wait 2 s → 8 s → 30 s (±20 % jitter) and go back to
   * queued; after three automatic retries (or any terminal error) the transfer is failed.
   */
  attemptFailed(
    transferId: string,
    error: TransferErrorKind,
    options: { retryable: boolean; missingBytes?: number | null } = { retryable: false },
  ): PersistedTransfer | null {
    const transfer = this.get(transferId);
    if (!transfer) return null;
    if (options.retryable && transfer.attempts < MAX_AUTOMATIC_RETRIES) {
      const delay = retryBackoffMs(transfer.attempts, this.random());
      this.retryAt.set(transferId, this.now() + delay);
      return this.update(transferId, {
        state: "queued",
        attempts: transfer.attempts + 1,
        bytesDone: null,
        error: null,
        missingBytes: null,
      });
    }
    this.retryAt.delete(transferId);
    return this.update(transferId, {
      state: "failed",
      bytesDone: null,
      error,
      missingBytes: options.missingBytes ?? null,
    });
  }

  /** When the next queued attempt may run, or null when it is queued with no backoff. */
  nextAttemptAt(transferId: string): number | null {
    return this.retryAt.get(transferId) ?? null;
  }

  laneBusy(direction: TransferDirection): boolean {
    const active = direction === "upload" ? UPLOAD_LANE_ACTIVE : DOWNLOAD_LANE_ACTIVE;
    return this.transfers.some(
      (transfer) => transfer.direction === direction && active.has(transfer.state),
    );
  }

  /** The first runnable item of a lane, respecting FIFO order and any pending backoff. */
  nextRunnable(direction: TransferDirection, now: number = this.now()): PersistedTransfer | null {
    if (this.laneBusy(direction)) return null;
    const ordered = [...this.transfers]
      .filter((transfer) => transfer.direction === direction)
      .sort(
        (a, b) =>
          a.createdAt - b.createdAt ||
          (a.transferId < b.transferId ? -1 : a.transferId > b.transferId ? 1 : 0),
      );
    for (const transfer of ordered) {
      if (transfer.state !== "queued") continue;
      const at = this.retryAt.get(transfer.transferId);
      if (at !== undefined && at > now) continue;
      return transfer;
    }
    return null;
  }

  /** The soonest queued retry that is waiting on its backoff timer, for the service scheduler. */
  nextWakeAt(): number | null {
    let earliest: number | null = null;
    for (const transfer of this.transfers) {
      if (transfer.state !== "queued") continue;
      const at = this.retryAt.get(transfer.transferId);
      if (at === undefined) continue;
      if (earliest === null || at < earliest) earliest = at;
    }
    return earliest;
  }

  /** Network lost: in-flight items pause without spending an automatic attempt. */
  markOffline(): boolean {
    let changed = false;
    for (const transfer of this.transfers) {
      if (
        transfer.state === "preparing" ||
        transfer.state === "uploading" ||
        transfer.state === "verifying" ||
        transfer.state === "downloading"
      ) {
        Object.assign(transfer, {
          state: "paused-offline",
          bytesDone: null,
          error: null,
          updatedAt: this.now(),
        });
        changed = true;
      }
    }
    if (changed) this.changed();
    return changed;
  }

  /** Network back: every paused-offline item rejoins its lane where it left off. */
  markOnline(): boolean {
    const at = this.now();
    let changed = false;
    for (const transfer of this.transfers) {
      if (transfer.state !== "paused-offline") continue;
      this.retryAt.delete(transfer.transferId);
      Object.assign(transfer, { state: "queued", updatedAt: at });
      changed = true;
    }
    if (changed) this.changed();
    return changed;
  }

  /** A 401 moves every non-failed item of this account to paused-auth. */
  markUnauthorized(): boolean {
    const at = this.now();
    let changed = false;
    for (const transfer of this.transfers) {
      if (transfer.state === "failed" || transfer.state === "paused-auth") continue;
      this.retryAt.delete(transfer.transferId);
      Object.assign(transfer, {
        state: "paused-auth",
        bytesDone: null,
        error: null,
        missingBytes: null,
        updatedAt: at,
      });
      changed = true;
    }
    if (changed) this.changed();
    return changed;
  }

  /** The same account signed in again (or a valid session arrived): auth-paused items retry. */
  resumeAfterAuth(): boolean {
    const at = this.now();
    let changed = false;
    for (const transfer of this.transfers) {
      if (transfer.state !== "paused-auth") continue;
      this.retryAt.delete(transfer.transferId);
      Object.assign(transfer, { state: "queued", updatedAt: at });
      changed = true;
    }
    if (changed) this.changed();
    return changed;
  }

  /** A user Retry (manual): reset the automatic counter and keep the intent/revision. */
  retry(transferId: string): boolean {
    const transfer = this.get(transferId);
    if (!transfer) return false;
    if (
      transfer.state !== "failed" &&
      transfer.state !== "interrupted" &&
      transfer.state !== "paused-offline"
    ) {
      return false;
    }
    this.retryAt.delete(transferId);
    this.update(transferId, {
      state: "queued",
      attempts: 0,
      error: null,
      missingBytes: null,
      bytesDone: null,
    });
    return true;
  }

  retryAllPending(): number {
    let count = 0;
    for (const transfer of this.transfers) {
      if (this.retry(transfer.transferId)) count += 1;
    }
    return count;
  }

  clearFinished(): number {
    const before = this.transfers.length;
    for (let i = this.transfers.length - 1; i >= 0; i -= 1) {
      if (this.transfers[i]!.state !== "failed") continue;
      this.retryAt.delete(this.transfers[i]!.transferId);
      this.transfers.splice(i, 1);
    }
    const removed = before - this.transfers.length;
    if (removed > 0) this.changed();
    return removed;
  }
}

export function toTransferView(transfer: PersistedTransfer): TransferView {
  const progress =
    (transfer.state === "uploading" || transfer.state === "downloading") &&
    transfer.bytesTotal !== null &&
    transfer.bytesDone !== null
      ? { sentBytes: transfer.bytesDone, totalBytes: transfer.bytesTotal }
      : null;
  return {
    transferId: transfer.transferId,
    direction: transfer.direction,
    assetId: transfer.assetId,
    localId: transfer.localId,
    workspaceId: transfer.workspaceId,
    state: transfer.state,
    progress,
    error: transfer.error,
    missingBytes: transfer.missingBytes,
    attempts: transfer.attempts,
    createdAt: transfer.createdAt,
    updatedAt: transfer.updatedAt,
  };
}
