// Rationale and contracts: features/cloud-transfers.md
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
  localId: string | null;
  workspaceId: string;
  state: TransferStateWithoutIdle;
  intentKey: string | null;
  revisionId: string | null;
  attempts: number;
  bytesTotal: number | null;
  bytesDone: number | null;
  error: TransferErrorKind | null;
  missingBytes: number | null;
  createdAt: number;
  updatedAt: number;
}

export const MAX_AUTOMATIC_RETRIES = 3;
export const RETRY_BACKOFF_MS = [2_000, 8_000, 30_000] as const;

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

export interface NewDownloadTransfer {
  transferId: string;
  assetId: string;
  workspaceId: string;
  createdAt?: number;
}

export interface TransferQueueDeps {
  now(): number;
  random?: () => number;
  onChange?: () => void;
}

const UPLOAD_LANE_ACTIVE: ReadonlySet<TransferStateWithoutIdle> = new Set([
  "preparing",
  "uploading",
  "verifying",
]);
const DOWNLOAD_LANE_ACTIVE: ReadonlySet<TransferStateWithoutIdle> = new Set([
  "preparing",
  "downloading",
  "verifying",
]);

export class TransferQueue {
  private readonly transfers: PersistedTransfer[];
  private readonly retryAt = new Map<string, number>();
  private readonly held = new Set<string>();

  constructor(
    initial: readonly PersistedTransfer[],
    private readonly deps: TransferQueueDeps,
  ) {
    this.transfers = initial.map((transfer) => ({ ...transfer }));
    for (const transfer of this.transfers) {
      if (transfer.direction === "upload" && transfer.state !== "cancelling") {
        this.held.add(transfer.transferId);
      }
    }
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

  hasDownloadFor(assetId: string): PersistedTransfer | null {
    return (
      this.transfers.find(
        (transfer) =>
          transfer.direction === "download" &&
          transfer.assetId === assetId &&
          transfer.state !== "failed",
      ) ?? null
    );
  }

  isUploading(workspaceId: string, _id: string, assetId: string): boolean {
    return this.transfers.some(
      (transfer) =>
        transfer.direction === "upload" &&
        transfer.workspaceId === workspaceId &&
        transfer.assetId === assetId &&
        transfer.state !== "failed" &&
        this.held.has(transfer.transferId),
    );
  }

  releaseHold(transferId: string): void {
    this.held.delete(transferId);
  }

  requeue(transferId: string): boolean {
    const transfer = this.get(transferId);
    if (!transfer) return false;
    this.retryAt.delete(transferId);
    return (
      this.update(transferId, {
        state: "queued",
        bytesDone: null,
        error: null,
        missingBytes: null,
      }) !== null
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
    this.held.add(input.transferId);
    this.changed();
    return transfer;
  }

  addDownload(input: NewDownloadTransfer): PersistedTransfer {
    const at = input.createdAt ?? this.now();
    const transfer: PersistedTransfer = {
      transferId: input.transferId,
      direction: "download",
      assetId: input.assetId,
      localId: null,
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
    this.held.delete(transferId);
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

  nextAttemptAt(transferId: string): number | null {
    return this.retryAt.get(transferId) ?? null;
  }

  laneBusy(direction: TransferDirection): boolean {
    const active = direction === "upload" ? UPLOAD_LANE_ACTIVE : DOWNLOAD_LANE_ACTIVE;
    return this.transfers.some(
      (transfer) => transfer.direction === direction && active.has(transfer.state),
    );
  }

  nextRunnable(
    direction: TransferDirection,
    now: number = this.now(),
    excluded?: ReadonlySet<string>,
  ): PersistedTransfer | null {
    if (this.laneBusy(direction)) return null;
    const ordered = [...this.transfers]
      .filter((transfer) => transfer.direction === direction && !excluded?.has(transfer.transferId))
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

  markUnauthorized(): boolean {
    const at = this.now();
    let changed = false;
    for (const transfer of this.transfers) {
      if (
        transfer.state === "failed" ||
        transfer.state === "paused-auth" ||
        transfer.state === "cancelling" ||
        transfer.state === "interrupted"
      )
        continue;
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

  retry(transferId: string, options: { localId?: string | null } = {}): boolean {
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
      ...(options.localId !== undefined ? { localId: options.localId } : {}),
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
