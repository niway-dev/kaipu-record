// Rationale and contracts: features/cloud-transfers.md
import { randomUUID } from "node:crypto";
import type { CreateUploadIntent } from "@kaipu/domain/schemas";
import type { StorageUsage } from "@shared/types/cloud-storage";
import type {
  EnqueueDownloadResult,
  EnqueueUploadResult,
  TransferCommandResult,
  TransferListResult,
  TransferView,
} from "@shared/types/cloud-transfers";
import { isUuid } from "@shared/types/cloud-transfers";
import type { LibraryItem } from "@shared/types/library-item";
import { withItemLock } from "../../library/item-lock";
import { isPlainItemId } from "../../library/library-vault";
import {
  isCloudAssetsError,
  type DownloadUrlResult,
  type UploadIntentResult,
} from "./cloud-assets-client";
import { TransferStore } from "./transfer-store";
import { toTransferView, TransferQueue, type PersistedTransfer } from "./transfer-queue";
import {
  runDownloadAttempt,
  type DownloadAttemptHooks,
  type DownloadAttemptResult,
  type DownloadRunnerDeps,
  type DownloadRunnerFs,
  type DownloadSourcePort,
} from "./download-runner";
import {
  runUploadAttempt,
  type UploadAttemptHooks,
  type UploadAttemptResult,
  type UploadRunnerDeps,
  type UploadRunnerFs,
  type UploadSourceResolution,
} from "./upload-runner";

export type EnqueueInspection =
  | { kind: "ok"; assetId: string }
  | {
      kind:
        | "not-found"
        | "metadata-issue"
        | "gif"
        | "evicted"
        | "still-copying"
        | "workspace-unavailable"
        | "local-only";
    };

export interface TransferSourcePort {
  inspect(workspaceId: string, localId: string): Promise<EnqueueInspection>;
  resolve(workspaceId: string, assetId: string): Promise<UploadSourceResolution>;
}

export interface CloudAssetsPort {
  createUploadIntent(token: string, input: CreateUploadIntent): Promise<UploadIntentResult>;
  confirmUpload(token: string, assetId: string, revisionId: string): Promise<unknown>;
  cancelUpload(token: string, assetId: string, revisionId: string): Promise<{ released: boolean }>;
  downloadUrl(token: string, assetId: string): Promise<DownloadUrlResult>;
}

export interface UploadCompletionInfo {
  userId: string;
  transferId: string;
  assetId: string;
  workspaceId: string;
  createdCloudAsset: boolean;
  revisionId: string | null;
}

export interface CloudTransferServiceDeps {
  account(): { userId: string; token: string } | null;
  onAccountChanged(listener: (userId: string | null) => void): () => void;
  flagOn(): boolean;
  userDataDir: string;
  sources: TransferSourcePort;
  downloads: DownloadSourcePort;
  fetchUsage(token: string): Promise<StorageUsage>;
  assets: CloudAssetsPort;
  isInCloud?(userId: string, assetId: string): Promise<boolean> | boolean;
  isOnline?(): boolean;
  offlinePollMs?: number;
  cancelRetryDelaysMs?: readonly number[];
  now?(): number;
  random?(): number;
  newId?(): string;
  fetch?: typeof fetch;
  fs?: Partial<UploadRunnerFs>;
  downloadFs?: Partial<DownloadRunnerFs>;
  sha256?: (path: string) => Promise<string>;
  onTransfersChanged?(): void;
  onLibraryChanged?(): void;
  onUploadFinished?(): Promise<void> | void;
  log?(message: string, error?: unknown): void;
}

interface AttemptContext {
  transferId: string;
  direction: "upload" | "download";
  controller: AbortController;
  cancelRequested: boolean;
  abortKind: "cancel" | "offline" | "account" | "flag-off" | null;
  done: Promise<void>;
  resolveDone: () => void;
  settled: boolean;
  epoch: number;
}

interface AccountState {
  userId: string;
  queue: TransferQueue;
  saveTail: Promise<void>;
  active: AttemptContext | null;
  downloadActive: AttemptContext | null;
  draining: Set<AttemptContext>;
  epochs: Map<string, number>;
  admissionMuted: boolean;
  admitting: Set<string>;
  admissionTail: Promise<void>;
  timer: NodeJS.Timeout | null;
  cancelling: Map<string, Promise<TransferCommandResult>>;
  finalizing: Map<string, Promise<void>>;
  cancelFailures: Map<string, number>;
  cancelRetryAt: Map<string, number>;
  cancelAuthWait: Set<string>;
}

const CANCEL_RETRY_DELAYS_MS = [2_000, 8_000, 30_000] as const;

type CancelErrorAction = "auth" | "retry" | "drop";

function classifyCancelError(error: unknown): CancelErrorAction {
  if (!isCloudAssetsError(error)) return "retry";
  if (error.kind === "unauthorized") return "auth";
  if (
    error.kind === "not-available" ||
    error.kind === "conflict" ||
    error.kind === "unsupported-type" ||
    error.kind === "file-too-large" ||
    error.kind === "quota-exceeded" ||
    error.kind === "intent-expired"
  ) {
    return "drop";
  }
  return "retry";
}

export class CloudTransferService {
  private readonly store: TransferStore;
  private readonly states = new Map<string, AccountState>();
  private readonly loading = new Map<string, Promise<AccountState>>();
  private activeUserId: string | null = null;
  private onlineOverride: boolean | null = null;
  private readonly readyPromise: Promise<void>;
  private readonly unsubscribe: () => void;
  private readonly now: () => number;
  private readonly nextRandom: () => number;
  private readonly nextId: () => string;
  private readonly log: (message: string, error?: unknown) => void;
  private readonly uploadCompletionListeners = new Set<(info: UploadCompletionInfo) => void>();
  private readonly cloudAssetOrigins = new Map<string, "new" | "existing">();
  private disposed = false;

  constructor(private readonly deps: CloudTransferServiceDeps) {
    this.store = new TransferStore(deps.userDataDir);
    this.now = deps.now ?? (() => Date.now());
    this.nextRandom = deps.random ?? (() => 0.5);
    this.nextId = deps.newId ?? randomUUID;
    this.log = deps.log ?? ((message, error) => console.error(message, error));
    this.unsubscribe = deps.onAccountChanged((userId) => {
      void this.handleAccountChanged(userId);
    });
    this.readyPromise = this.handleAccountChanged(deps.account()?.userId ?? null);
  }

  ready(): Promise<void> {
    return this.readyPromise;
  }

  onUploadCompleted(listener: (info: UploadCompletionInfo) => void): () => void {
    this.uploadCompletionListeners.add(listener);
    return () => this.uploadCompletionListeners.delete(listener);
  }

  dispose(): void {
    this.disposed = true;
    this.unsubscribe();
    for (const state of this.states.values()) {
      this.clearTimer(state);
      if (state.active) {
        state.active.abortKind = "account";
        state.active.controller.abort();
      }
      if (state.downloadActive) {
        state.downloadActive.abortKind = "account";
        state.downloadActive.controller.abort();
      }
    }
  }

  private abortLane(
    state: AccountState,
    lane: "active" | "downloadActive",
    abortKind: AttemptContext["abortKind"],
  ): void {
    const context = state[lane];
    if (!context) return;
    state[lane] = null;
    state.draining.add(context);
    context.abortKind = abortKind;
    context.controller.abort();
  }

  private laneDraining(state: AccountState, direction: "upload" | "download"): boolean {
    for (const context of state.draining) {
      if (context.direction === direction) return true;
    }
    return false;
  }

  private async getState(userId: string): Promise<AccountState> {
    const existing = this.states.get(userId);
    if (existing) return existing;
    let pending = this.loading.get(userId);
    if (!pending) {
      pending = this.loadState(userId);
      this.loading.set(userId, pending);
    }
    try {
      return await pending;
    } finally {
      if (this.loading.get(userId) === pending) this.loading.delete(userId);
    }
  }

  private async loadState(userId: string): Promise<AccountState> {
    const initial = await this.store.load(userId);
    let state!: AccountState;
    const queue = new TransferQueue(initial, {
      now: () => this.now(),
      random: () => this.nextRandom(),
      onChange: () => this.queueChanged(state),
    });
    state = {
      userId,
      queue,
      saveTail: Promise.resolve(),
      active: null,
      downloadActive: null,
      draining: new Set(),
      epochs: new Map(),
      admissionMuted: false,
      admitting: new Set(),
      admissionTail: Promise.resolve(),
      timer: null,
      cancelling: new Map(),
      finalizing: new Map(),
      cancelFailures: new Map(),
      cancelRetryAt: new Map(),
      cancelAuthWait: new Set(),
    };
    this.states.set(userId, state);
    for (const transfer of queue.list()) {
      if (transfer.direction !== "download") continue;
      if (transfer.state !== "interrupted") continue;
      await this.deps.downloads
        .cleanupPart(transfer.workspaceId, transfer.transferId)
        .catch(() => undefined);
    }
    return state;
  }

  async handleAccountChanged(userId: string | null): Promise<void> {
    if (this.disposed) return;
    const previous = this.activeUserId;
    this.activeUserId = userId;
    if (!this.deps.flagOn()) {
      if (previous && previous !== userId) {
        const old = this.states.get(previous);
        if (old) {
          this.abortLane(old, "active", "account");
          this.abortLane(old, "downloadActive", "account");
        }
      }
      return;
    }
    if (previous && previous !== userId) {
      const old = this.states.get(previous);
      if (old) {
        this.clearTimer(old);
        const changed = old.queue.markUnauthorized();
        this.abortLane(old, "active", "account");
        this.abortLane(old, "downloadActive", "account");
        if (changed) {
          await this.persistNow(old);
          this.emitChanged(old);
        }
      }
    }
    if (!userId) {
      if (previous) this.emitCurrent();
      return;
    }
    const state = await this.getState(userId);
    if (this.activeUserId !== userId) return;
    state.cancelAuthWait.clear();
    let resumed = false;
    if (!state.active && !state.downloadActive && state.queue.resumeAfterAuth()) {
      await this.persistNow(state);
      resumed = true;
    }
    if (resumed || previous !== userId) this.emitChanged(state);
    this.schedule(state);
  }

  setOnline(online: boolean): void {
    this.onlineOverride = online;
    if (!this.deps.flagOn()) return;
    const state = this.activeUserId ? this.states.get(this.activeUserId) : undefined;
    if (!state) return;
    if (!online) {
      this.clearTimer(state);
      if (state.active && !state.active.cancelRequested) {
        state.active.abortKind = "offline";
        state.active.controller.abort();
      }
      if (state.downloadActive && !state.downloadActive.cancelRequested) {
        state.downloadActive.abortKind = "offline";
        state.downloadActive.controller.abort();
      }
      if (state.queue.markOffline()) {
        void this.persistNow(state);
        this.emitChanged(state);
      }
      return;
    }
    if (state.queue.markOnline()) {
      void this.persistNow(state);
      this.emitChanged(state);
    }
    this.schedule(state);
  }

  onFlagChanged(): void {
    if (!this.deps.flagOn()) {
      for (const state of this.states.values()) {
        this.clearTimer(state);
        this.abortLane(state, "active", "flag-off");
        this.abortLane(state, "downloadActive", "flag-off");
        let changed = false;
        for (const transfer of state.queue.list()) {
          if (
            transfer.state === "preparing" ||
            transfer.state === "uploading" ||
            transfer.state === "verifying" ||
            transfer.state === "downloading"
          ) {
            changed = state.queue.requeue(transfer.transferId) || changed;
          }
        }
        if (changed) void this.persistNow(state);
      }
      return;
    }
    const userId = this.activeUserId;
    if (!userId) return;
    void this.getState(userId).then(async (state) => {
      if (this.disposed || this.activeUserId !== userId || !this.deps.flagOn()) return;
      state.cancelAuthWait.clear();
      let resumed = false;
      const account = this.deps.account();
      if (account && account.userId === userId && !state.active && !state.downloadActive) {
        resumed = state.queue.resumeAfterAuth();
      }
      if (resumed) await this.persistNow(state);
      this.emitChanged(state);
      this.schedule(state);
    });
  }

  private queueChanged(state: AccountState): void {
    if (state.admissionMuted) return;
    void this.persistNow(state);
    this.emitChanged(state);
  }

  private snapshotTransfers(state: AccountState): PersistedTransfer[] {
    return state.queue
      .list()
      .filter((transfer) => !state.admitting.has(transfer.transferId))
      .map((transfer) => ({ ...transfer }));
  }

  private persistRun(state: AccountState): Promise<void> {
    const run = state.saveTail.then(() =>
      this.store.save(state.userId, this.snapshotTransfers(state)),
    );
    state.saveTail = run.then(
      () => undefined,
      (error) => {
        this.log("transfers.persist.failed", error instanceof Error ? error.name : "unknown");
      },
    );
    return run;
  }

  private persistNow(state: AccountState): Promise<void> {
    return this.persistRun(state).then(
      () => undefined,
      () => undefined,
    );
  }

  private async persistCheckpoint(state: AccountState): Promise<boolean> {
    try {
      await this.persistRun(state);
      return true;
    } catch {
      return false;
    }
  }

  private persistAdmission(state: AccountState, transferId: string): Promise<boolean> {
    const run = state.saveTail.then(async () => {
      try {
        await this.store.save(
          state.userId,
          state.queue.list().map((transfer) => ({ ...transfer })),
        );
        state.admitting.delete(transferId);
        return true;
      } catch (error) {
        state.admitting.delete(transferId);
        state.admissionMuted = true;
        try {
          state.queue.remove(transferId);
        } finally {
          state.admissionMuted = false;
        }
        this.log("transfers.persist.failed", error instanceof Error ? error.name : "unknown");
        return false;
      }
    });
    state.saveTail = run.then(() => undefined);
    return run;
  }

  private withAdmission<T>(state: AccountState, run: () => Promise<T>): Promise<T> {
    const result = state.admissionTail.then(run, run);
    state.admissionTail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private emitChanged(state: AccountState): void {
    if (!this.deps.flagOn() || this.activeUserId !== state.userId) return;
    this.deps.onTransfersChanged?.();
    this.deps.onLibraryChanged?.();
  }

  private emitProgress(state: AccountState): void {
    if (!this.deps.flagOn() || this.activeUserId !== state.userId) return;
    this.deps.onTransfersChanged?.();
  }

  private emitCurrent(): void {
    if (!this.deps.flagOn()) return;
    this.deps.onTransfersChanged?.();
    this.deps.onLibraryChanged?.();
  }

  private effectiveOnline(): boolean {
    return this.onlineOverride ?? this.deps.isOnline?.() ?? true;
  }

  private clearTimer(state: AccountState): void {
    if (state.timer) {
      clearTimeout(state.timer);
      state.timer = null;
    }
  }

  private scheduleTimer(state: AccountState, delayMs: number): void {
    this.clearTimer(state);
    const timer = setTimeout(
      () => {
        state.timer = null;
        if (this.disposed || this.activeUserId !== state.userId) return;
        this.schedule(state);
      },
      Math.max(0, delayMs),
    );
    timer.unref?.();
    state.timer = timer;
  }

  private hasWaitingItems(state: AccountState): boolean {
    return state.queue
      .list()
      .some((transfer) => transfer.state !== "failed" && transfer.state !== "paused-auth");
  }

  private scheduleNextWake(state: AccountState): void {
    const now = this.now();
    let wakeAt: number | null = null;
    const consider = (at: number | null): void => {
      if (at === null) return;
      if (wakeAt === null || at < wakeAt) wakeAt = at;
    };
    if (!this.effectiveOnline()) {
      if (this.hasWaitingItems(state)) consider(now + (this.deps.offlinePollMs ?? 5_000));
    } else {
      if (!state.active && !state.downloadActive && state.draining.size === 0) {
        consider(state.queue.nextWakeAt());
      }
      for (const transfer of state.queue.list()) {
        if (transfer.state !== "cancelling") continue;
        if (state.cancelAuthWait.has(transfer.transferId)) continue;
        const at = state.cancelRetryAt.get(transfer.transferId);
        if (at !== undefined && at > now) consider(at);
      }
    }
    if (wakeAt === null) {
      this.clearTimer(state);
      return;
    }
    this.scheduleTimer(state, wakeAt - now);
  }

  private schedule(state: AccountState): void {
    if (this.disposed) return;
    if (!this.deps.flagOn()) return;
    if (this.activeUserId !== state.userId) return;
    if (!this.effectiveOnline()) {
      this.scheduleNextWake(state);
      return;
    }
    if (state.queue.markOnline()) {
      void this.persistNow(state);
      this.emitChanged(state);
    }
    const now = this.now();
    for (const transfer of state.queue.list()) {
      if (transfer.state !== "cancelling") continue;
      const id = transfer.transferId;
      if (state.cancelling.has(id) || state.finalizing.has(id)) continue;
      if (state.cancelAuthWait.has(id)) continue;
      if ((state.cancelRetryAt.get(id) ?? 0) > now) continue;
      this.startCancelCleanup(state, id);
    }
    if (!state.active && !this.laneDraining(state, "upload")) {
      const next = state.queue.nextRunnable("upload", now, state.admitting);
      if (next) void this.runUpload(state, next);
    }
    if (!state.downloadActive && !this.laneDraining(state, "download")) {
      const next = state.queue.nextRunnable("download", now, state.admitting);
      if (next) void this.runDownload(state, next);
    }
    this.scheduleNextWake(state);
  }

  private finishContext(state: AccountState, context: AttemptContext): void {
    if (state.active === context) state.active = null;
    if (state.downloadActive === context) state.downloadActive = null;
    state.draining.delete(context);
    if (
      state.epochs.get(context.transferId) === context.epoch &&
      !state.queue.get(context.transferId)
    ) {
      state.epochs.delete(context.transferId);
    }
    if (!context.settled) {
      context.settled = true;
      context.resolveDone();
    }
  }

  private async runUpload(state: AccountState, transfer: PersistedTransfer): Promise<void> {
    const account = this.deps.account();
    if (!account || account.userId !== state.userId) return;
    const token = account.token;
    const id = transfer.transferId;
    const epoch = (state.epochs.get(id) ?? 0) + 1;
    state.epochs.set(id, epoch);
    const controller = new AbortController();
    let resolveDone!: () => void;
    const done = new Promise<void>((resolve) => (resolveDone = resolve));
    const context: AttemptContext = {
      transferId: id,
      direction: "upload",
      controller,
      cancelRequested: false,
      abortKind: null,
      done,
      resolveDone,
      settled: false,
      epoch,
    };
    state.active = context;

    const live = () =>
      state.active === context && !context.cancelRequested && context.abortKind === null;
    const canWriteMetadata = () =>
      state.epochs.get(id) === context.epoch && state.queue.get(id) !== null;
    const hooks: UploadAttemptHooks = {
      setPreparing: () => {
        if (!live()) return;
        state.queue.beginPreparing(id);
        void this.persistNow(state);
      },
      setIntentKey: async (key) => {
        if (!canWriteMetadata()) throw new Error("transfers.metadata.unavailable");
        state.queue.setIntentKey(id, key);
        if (!(await this.persistCheckpoint(state))) {
          throw new Error("transfers.persist.failed");
        }
      },
      setCloudAssetOrigin: (origin) => {
        this.cloudAssetOrigins.set(id, origin);
      },
      setRevisionId: async (revisionId) => {
        if (!canWriteMetadata()) return;
        state.queue.setRevisionId(id, revisionId);
        await this.persistNow(state);
      },
      setUploading: (totalBytes) => {
        if (!live()) return;
        state.queue.setUploading(id, totalBytes);
        void this.persistNow(state);
      },
      setProgress: (sentBytes) => {
        if (!live()) return;
        state.queue.setProgress(id, sentBytes, false);
        this.emitProgress(state);
      },
      setVerifying: () => {
        if (!live()) return;
        state.queue.beginVerifying(id);
        void this.persistNow(state);
      },
      isCancelRequested: () => context.cancelRequested || context.abortKind !== null,
      signal: controller.signal,
    };
    const runnerDeps: UploadRunnerDeps = {
      resolveSource: (workspaceId, assetId) => this.deps.sources.resolve(workspaceId, assetId),
      fetchUsage: () => this.deps.fetchUsage(token),
      createIntent: (input) => this.deps.assets.createUploadIntent(token, input),
      confirm: (assetId, revisionId) => this.deps.assets.confirmUpload(token, assetId, revisionId),
      isOnline: () => this.effectiveOnline(),
      now: () => this.now(),
      ...(this.deps.fetch ? { fetch: this.deps.fetch } : {}),
      ...(this.deps.fs ? { fs: this.deps.fs } : {}),
      ...(this.deps.sha256 ? { sha256: this.deps.sha256 } : {}),
    };

    let result: UploadAttemptResult;
    try {
      result = await runUploadAttempt(
        {
          transferId: id,
          workspaceId: transfer.workspaceId,
          assetId: transfer.assetId,
          intentKey: transfer.intentKey,
          revisionId: transfer.revisionId,
          cloudAssetOrigin: this.cloudAssetOrigins.get(id) ?? null,
        },
        hooks,
        runnerDeps,
      );
    } catch (error) {
      this.log("transfers.upload.failed", error instanceof Error ? error.name : "unknown");
      result = { kind: "failed", error: "unknown", retryable: false };
    }

    if (state.active !== context) {
      this.finishContext(state, context);
      if (this.deps.flagOn() && this.activeUserId === state.userId) this.schedule(state);
      return;
    }
    if (context.abortKind === "account") {
      this.finishContext(state, context);
      if (this.deps.flagOn() && this.activeUserId === state.userId) this.schedule(state);
      return;
    }
    if (context.abortKind === "offline") {
      this.finishContext(state, context);
      this.schedule(state);
      return;
    }
    if (context.abortKind === "flag-off") {
      this.finishContext(state, context);
      return;
    }
    if (context.cancelRequested && result.kind !== "done") {
      await this.persistNow(state);
      this.finishContext(state, context);
      if (this.activeUserId === state.userId) this.schedule(state);
      return;
    }

    switch (result.kind) {
      case "done": {
        const uploadedRevisionId = state.queue.get(id)?.revisionId ?? null;
        state.queue.remove(id);
        const info: UploadCompletionInfo = {
          userId: state.userId,
          transferId: id,
          assetId: transfer.assetId,
          workspaceId: transfer.workspaceId,
          createdCloudAsset: this.cloudAssetOrigins.get(id) === "new",
          revisionId: uploadedRevisionId,
        };
        for (const listener of this.uploadCompletionListeners) {
          try {
            listener(info);
          } catch (error) {
            this.log(
              "transfers.completion.listener.failed",
              error instanceof Error ? error.name : "unknown",
            );
          }
        }
        this.cloudAssetOrigins.delete(id);
        await this.persistNow(state);
        this.emitChanged(state);
        try {
          await this.deps.onUploadFinished?.();
        } catch (error) {
          this.log("transfers.refresh.failed", error instanceof Error ? error.name : "unknown");
        }
        break;
      }
      case "unauthorized":
        state.queue.markUnauthorized();
        await this.persistNow(state);
        this.emitChanged(state);
        break;
      case "offline":
        state.queue.markOffline();
        await this.persistNow(state);
        this.emitChanged(state);
        break;
      case "cancelled":
        state.queue.attemptFailed(id, "network", { retryable: false });
        await this.persistNow(state);
        this.emitChanged(state);
        break;
      case "failed":
        state.queue.attemptFailed(id, result.error, {
          retryable: result.retryable,
          ...(result.missingBytes !== undefined ? { missingBytes: result.missingBytes } : {}),
        });
        await this.persistNow(state);
        this.emitChanged(state);
        break;
    }
    this.finishContext(state, context);
    this.schedule(state);
  }

  private async runDownload(state: AccountState, transfer: PersistedTransfer): Promise<void> {
    const account = this.deps.account();
    if (!account || account.userId !== state.userId) return;
    const token = account.token;
    const id = transfer.transferId;
    const epoch = (state.epochs.get(id) ?? 0) + 1;
    state.epochs.set(id, epoch);
    const controller = new AbortController();
    let resolveDone!: () => void;
    const done = new Promise<void>((resolve) => (resolveDone = resolve));
    const context: AttemptContext = {
      transferId: id,
      direction: "download",
      controller,
      cancelRequested: false,
      abortKind: null,
      done,
      resolveDone,
      settled: false,
      epoch,
    };
    state.downloadActive = context;

    const live = () =>
      state.downloadActive === context && !context.cancelRequested && context.abortKind === null;
    const hooks: DownloadAttemptHooks = {
      setPreparing: () => {
        if (!live()) return;
        state.queue.beginPreparing(id);
        void this.persistNow(state);
      },
      setDownloading: (totalBytes) => {
        if (!live()) return;
        state.queue.beginDownloading(id, totalBytes);
        void this.persistNow(state);
      },
      setProgress: (doneBytes) => {
        if (!live()) return;
        state.queue.setProgress(id, doneBytes, false);
        this.emitProgress(state);
      },
      setVerifying: () => {
        if (!live()) return;
        state.queue.beginVerifying(id);
        void this.persistNow(state);
      },
      isCancelRequested: () => context.cancelRequested || context.abortKind !== null,
      signal: controller.signal,
    };
    const runnerDeps: DownloadRunnerDeps = {
      resolve: (workspaceId, assetId) =>
        this.deps.downloads.resolve(workspaceId, state.userId, assetId),
      downloadUrl: (assetId) => this.deps.assets.downloadUrl(token, assetId),
      isOnline: () => this.effectiveOnline(),
      now: () => this.now(),
      ...(this.deps.fetch ? { fetch: this.deps.fetch } : {}),
      ...(this.deps.downloadFs ? { fs: this.deps.downloadFs } : {}),
    };

    let result: DownloadAttemptResult;
    try {
      result = await runDownloadAttempt(
        { transferId: id, workspaceId: transfer.workspaceId, assetId: transfer.assetId },
        hooks,
        runnerDeps,
      );
    } catch (error) {
      this.log("transfers.download.failed", error instanceof Error ? error.name : "unknown");
      result = { kind: "failed", error: "unknown", retryable: false };
    }

    if (state.downloadActive !== context) {
      this.finishContext(state, context);
      if (this.deps.flagOn() && this.activeUserId === state.userId) this.schedule(state);
      return;
    }
    if (context.abortKind === "account") {
      this.finishContext(state, context);
      if (this.deps.flagOn() && this.activeUserId === state.userId) this.schedule(state);
      return;
    }
    if (context.abortKind === "offline") {
      this.finishContext(state, context);
      this.schedule(state);
      return;
    }
    if (context.abortKind === "flag-off") {
      this.finishContext(state, context);
      return;
    }
    if (context.cancelRequested) {
      await this.persistNow(state);
      this.finishContext(state, context);
      if (this.activeUserId === state.userId) this.schedule(state);
      return;
    }

    switch (result.kind) {
      case "done":
        state.queue.remove(id);
        await this.persistNow(state);
        this.emitChanged(state);
        break;
      case "unauthorized":
        state.queue.markUnauthorized();
        await this.persistNow(state);
        this.emitChanged(state);
        break;
      case "offline":
        state.queue.markOffline();
        await this.persistNow(state);
        this.emitChanged(state);
        break;
      case "cancelled":
        state.queue.attemptFailed(id, "network", { retryable: false });
        await this.persistNow(state);
        this.emitChanged(state);
        break;
      case "failed":
        state.queue.attemptFailed(id, result.error, { retryable: result.retryable });
        await this.persistNow(state);
        this.emitChanged(state);
        break;
    }
    this.finishContext(state, context);
    this.schedule(state);
  }

  async enqueueUpload(input: {
    workspaceId: unknown;
    localId: unknown;
    assetId: unknown;
  }): Promise<EnqueueUploadResult> {
    if (!this.deps.flagOn()) return { ok: false, reason: "flag-off" };
    const account = this.deps.account();
    if (!account) return { ok: false, reason: "signed-out" };
    if (
      typeof input.workspaceId !== "string" ||
      input.workspaceId.length === 0 ||
      typeof input.localId !== "string" ||
      !isPlainItemId(input.localId) ||
      !isUuid(input.assetId)
    ) {
      return { ok: false, reason: "invalid-id" };
    }
    const workspaceId = input.workspaceId;
    const localId = input.localId;
    const assetId = input.assetId;
    const state = await this.getState(account.userId);
    if (this.activeUserId !== account.userId) return { ok: false, reason: "signed-out" };
    return withItemLock(workspaceId, localId, async () => {
      if (!this.deps.flagOn()) return { ok: false, reason: "flag-off" };
      const live = this.deps.account();
      if (!live || live.userId !== account.userId || this.activeUserId !== account.userId) {
        return { ok: false, reason: "signed-out" };
      }
      if (this.store.isBlocked(account.userId)) {
        return { ok: false, reason: "store-unavailable" };
      }
      if (state.queue.hasUploadFor(assetId)) {
        return { ok: false, reason: "already-uploading" };
      }
      if (await this.deps.isInCloud?.(account.userId, assetId)) {
        return { ok: false, reason: "already-in-cloud" };
      }
      const inspection = await this.deps.sources.inspect(workspaceId, localId);
      if (inspection.kind !== "ok") {
        return {
          ok: false,
          reason: inspection.kind === "local-only" ? "local-only" : inspection.kind,
        };
      }
      if (inspection.assetId !== assetId) return { ok: false, reason: "asset-mismatch" };
      if (!this.deps.flagOn()) return { ok: false, reason: "flag-off" };
      const current = this.deps.account();
      if (!current || current.userId !== account.userId || this.activeUserId !== account.userId) {
        return { ok: false, reason: "signed-out" };
      }
      if (this.store.isBlocked(account.userId)) {
        return { ok: false, reason: "store-unavailable" };
      }
      if (state.queue.hasUploadFor(assetId)) {
        return { ok: false, reason: "already-uploading" };
      }

      return this.withAdmission(state, async () => {
        const transferId = this.nextId();
        state.admitting.add(transferId);
        state.admissionMuted = true;
        try {
          state.queue.addUpload({
            transferId,
            assetId,
            localId,
            workspaceId,
          });
        } finally {
          state.admissionMuted = false;
        }
        if (!(await this.persistAdmission(state, transferId))) {
          return { ok: false, reason: "store-unavailable" };
        }
        this.emitChanged(state);
        if (this.activeUserId === state.userId) this.schedule(state);
        return { ok: true, transferId };
      });
    });
  }

  async enqueueDownload(input: {
    workspaceId: unknown;
    assetId: unknown;
  }): Promise<EnqueueDownloadResult> {
    if (!this.deps.flagOn()) return { ok: false, reason: "flag-off" };
    const account = this.deps.account();
    if (!account) return { ok: false, reason: "signed-out" };
    if (
      typeof input.workspaceId !== "string" ||
      input.workspaceId.length === 0 ||
      !isUuid(input.assetId)
    ) {
      return { ok: false, reason: "invalid-id" };
    }
    const workspaceId = input.workspaceId;
    const assetId = input.assetId;
    const state = await this.getState(account.userId);
    if (this.activeUserId !== account.userId) return { ok: false, reason: "signed-out" };
    if (this.store.isBlocked(account.userId)) return { ok: false, reason: "store-unavailable" };
    if (state.queue.hasDownloadFor(assetId)) return { ok: false, reason: "already-downloading" };
    const entry = await this.deps.downloads.catalogEntry(account.userId, assetId);
    if (!entry) return { ok: false, reason: "not-in-cloud" };
    const location = await this.deps.downloads.location(workspaceId, assetId).catch(() => null);
    if (location?.kind === "no-vault") return { ok: false, reason: "workspace-unavailable" };
    if (location?.kind === "local") return { ok: false, reason: "already-local" };
    if (location?.kind === "trashed") {
      return {
        ok: false,
        reason: "in-trash",
        ...(location.restorable ? { entryId: location.entryId } : {}),
      };
    }
    if (!this.deps.flagOn()) return { ok: false, reason: "flag-off" };
    const current = this.deps.account();
    if (!current || current.userId !== account.userId || this.activeUserId !== account.userId) {
      return { ok: false, reason: "signed-out" };
    }
    if (this.store.isBlocked(account.userId)) return { ok: false, reason: "store-unavailable" };
    if (state.queue.hasDownloadFor(assetId)) return { ok: false, reason: "already-downloading" };
    return this.withAdmission(state, async () => {
      if (state.queue.hasDownloadFor(assetId)) {
        return { ok: false, reason: "already-downloading" };
      }
      const transferId = this.nextId();
      state.admitting.add(transferId);
      state.admissionMuted = true;
      try {
        state.queue.addDownload({ transferId, assetId, workspaceId });
      } finally {
        state.admissionMuted = false;
      }
      if (!(await this.persistAdmission(state, transferId))) {
        return { ok: false, reason: "store-unavailable" };
      }
      this.emitChanged(state);
      if (this.activeUserId === state.userId) this.schedule(state);
      return { ok: true, transferId };
    });
  }

  async cancel(transferId: unknown): Promise<TransferCommandResult> {
    if (!this.deps.flagOn()) return { ok: false, reason: "flag-off" };
    const account = this.deps.account();
    if (!account) return { ok: false, reason: "signed-out" };
    if (!isUuid(transferId)) return { ok: false, reason: "invalid-id" };
    const state = await this.getState(account.userId);
    if (this.activeUserId !== account.userId) return { ok: false, reason: "signed-out" };
    const existing = state.cancelling.get(transferId);
    if (existing) return existing;
    if (!state.queue.get(transferId)) return { ok: false, reason: "not-found" };
    const promise = this.doCancel(state, transferId);
    state.cancelling.set(transferId, promise);
    try {
      return await promise;
    } finally {
      state.cancelling.delete(transferId);
      if (this.activeUserId === state.userId) this.schedule(state);
    }
  }

  private clearCancelState(state: AccountState, transferId: string): void {
    state.cancelFailures.delete(transferId);
    state.cancelRetryAt.delete(transferId);
    state.cancelAuthWait.delete(transferId);
  }

  private async dropCancelling(state: AccountState, transferId: string): Promise<void> {
    if (!state.queue.get(transferId)) return;
    state.queue.remove(transferId);
    this.cloudAssetOrigins.delete(transferId);
    this.clearCancelState(state, transferId);
    await this.persistNow(state);
    this.emitChanged(state);
    this.schedule(state);
  }

  private async handleCancelFailure(
    state: AccountState,
    transferId: string,
    error: unknown,
  ): Promise<CancelErrorAction> {
    const action = classifyCancelError(error);
    if (action === "auth") {
      state.cancelRetryAt.delete(transferId);
      state.cancelAuthWait.add(transferId);
      if (state.queue.markUnauthorized()) {
        await this.persistNow(state);
        this.emitChanged(state);
      }
      return "auth";
    }
    if (action === "drop") {
      await this.dropCancelling(state, transferId);
      return "drop";
    }
    const delays = this.deps.cancelRetryDelaysMs ?? CANCEL_RETRY_DELAYS_MS;
    const failures = (state.cancelFailures.get(transferId) ?? 0) + 1;
    if (failures > delays.length) {
      await this.dropCancelling(state, transferId);
      return "drop";
    }
    state.cancelFailures.set(transferId, failures);
    const delay = delays[Math.min(failures - 1, delays.length - 1)] ?? 0;
    state.cancelRetryAt.set(transferId, this.now() + Math.max(0, delay));
    this.schedule(state);
    return "retry";
  }

  private startCancelCleanup(state: AccountState, transferId: string): void {
    if (state.finalizing.has(transferId)) return;
    const run = this.finishCancelling(state, transferId).finally(() => {
      state.finalizing.delete(transferId);
    });
    state.finalizing.set(transferId, run);
  }

  private async finishCancelling(state: AccountState, transferId: string): Promise<void> {
    if (!this.deps.flagOn()) return;
    const transfer = state.queue.get(transferId);
    if (!transfer || transfer.state !== "cancelling") return;
    if (state.cancelAuthWait.has(transferId)) return;
    const account = this.deps.account();
    if (!account || account.userId !== state.userId) return;
    state.queue.releaseHold(transferId);
    if (transfer.revisionId) {
      try {
        await this.deps.assets.cancelUpload(account.token, transfer.assetId, transfer.revisionId);
      } catch (error) {
        await this.handleCancelFailure(state, transferId, error);
        return;
      }
    }
    if (!state.queue.get(transferId)) return;
    state.queue.remove(transferId);
    this.cloudAssetOrigins.delete(transferId);
    this.clearCancelState(state, transferId);
    await this.persistNow(state);
    if (this.deps.flagOn() && this.activeUserId === state.userId) {
      this.emitChanged(state);
      this.schedule(state);
    }
  }

  private async doCancel(state: AccountState, transferId: string): Promise<TransferCommandResult> {
    const transfer = state.queue.get(transferId);
    if (!transfer) return { ok: true };
    const active =
      state.active?.transferId === transferId
        ? state.active
        : state.downloadActive?.transferId === transferId
          ? state.downloadActive
          : ([...state.draining].find((context) => context.transferId === transferId) ?? null);
    if (active) {
      active.cancelRequested = true;
      active.abortKind = "cancel";
      state.queue.markCancelling(transferId);
      await this.persistNow(state);
      this.emitChanged(state);
      active.controller.abort();
      await active.done;
      state.queue.releaseHold(transferId);
      if (!this.deps.flagOn()) return { ok: false, reason: "flag-off" };
    } else if (transfer.revisionId || transfer.state === "failed") {
      state.queue.markCancelling(transferId);
      state.queue.releaseHold(transferId);
      await this.persistNow(state);
      this.emitChanged(state);
    }

    const current = state.queue.get(transferId);
    if (!current) {
      this.clearCancelState(state, transferId);
      this.schedule(state);
      return { ok: true };
    }
    const account = this.deps.account();
    if (!account || account.userId !== state.userId) return { ok: false, reason: "signed-out" };
    if (!current.revisionId) {
      state.queue.remove(transferId);
      this.cloudAssetOrigins.delete(transferId);
      this.clearCancelState(state, transferId);
      await this.persistNow(state);
      this.emitChanged(state);
      this.schedule(state);
      return { ok: true };
    }
    try {
      await this.deps.assets.cancelUpload(account.token, current.assetId, current.revisionId);
      state.queue.remove(transferId);
      this.cloudAssetOrigins.delete(transferId);
      this.clearCancelState(state, transferId);
      await this.persistNow(state);
      this.emitChanged(state);
      this.schedule(state);
      return { ok: true };
    } catch (error) {
      const action = await this.handleCancelFailure(state, transferId, error);
      if (action === "auth") return { ok: false, reason: "signed-out" };
      if (action === "drop") return { ok: true };
      return { ok: false, reason: "unknown" };
    }
  }

  private async admitRetry(
    state: AccountState,
    userId: string,
    transferId: string,
  ): Promise<TransferCommandResult> {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (!this.deps.flagOn()) return { ok: false, reason: "flag-off" };
      const live = this.deps.account();
      if (!live || live.userId !== userId || this.activeUserId !== userId) {
        return { ok: false, reason: "signed-out" };
      }
      const transfer = state.queue.get(transferId);
      if (!transfer) return { ok: false, reason: "not-found" };
      if (transfer.direction === "download") {
        if (!state.queue.retry(transferId)) return { ok: false, reason: "not-retryable" };
        await this.persistNow(state);
        this.emitChanged(state);
        this.schedule(state);
        return { ok: true };
      }
      const probe = await this.deps.sources.resolve(transfer.workspaceId, transfer.assetId);
      if (probe.kind !== "ok" || probe.source.assetId !== transfer.assetId) {
        return {
          ok: false,
          reason: probe.kind === "ok" || probe.kind === "not-found" ? "not-found" : "not-retryable",
        };
      }
      const lockedId = probe.source.localId;
      let relocatedTo: string | null = null;
      const result = await withItemLock(
        transfer.workspaceId,
        lockedId,
        async (): Promise<TransferCommandResult> => {
          if (!this.deps.flagOn()) return { ok: false, reason: "flag-off" };
          const currentAccount = this.deps.account();
          if (!currentAccount || currentAccount.userId !== userId || this.activeUserId !== userId) {
            return { ok: false, reason: "signed-out" };
          }
          const current = state.queue.get(transferId);
          if (!current) return { ok: false, reason: "not-found" };
          const resolved = await this.deps.sources.resolve(current.workspaceId, current.assetId);
          if (resolved.kind !== "ok" || resolved.source.assetId !== current.assetId) {
            return {
              ok: false,
              reason:
                resolved.kind === "ok" || resolved.kind === "not-found"
                  ? "not-found"
                  : "not-retryable",
            };
          }
          if (resolved.source.localId !== lockedId) {
            relocatedTo = resolved.source.localId;
            return { ok: false, reason: "unknown" };
          }
          if (!state.queue.retry(transferId, { localId: resolved.source.localId })) {
            return { ok: false, reason: "not-retryable" };
          }
          await this.persistNow(state);
          this.emitChanged(state);
          this.schedule(state);
          return { ok: true };
        },
      );
      if (relocatedTo !== null) continue;
      return result;
    }
    return { ok: false, reason: "unknown" };
  }

  async retry(transferId: unknown): Promise<TransferCommandResult> {
    if (!this.deps.flagOn()) return { ok: false, reason: "flag-off" };
    const account = this.deps.account();
    if (!account) return { ok: false, reason: "signed-out" };
    if (!isUuid(transferId)) return { ok: false, reason: "invalid-id" };
    const state = await this.getState(account.userId);
    if (this.activeUserId !== account.userId) return { ok: false, reason: "signed-out" };
    return this.admitRetry(state, account.userId, transferId);
  }

  async retryAllPending(): Promise<TransferCommandResult> {
    if (!this.deps.flagOn()) return { ok: false, reason: "flag-off" };
    const account = this.deps.account();
    if (!account) return { ok: false, reason: "signed-out" };
    const state = await this.getState(account.userId);
    if (this.activeUserId !== account.userId) return { ok: false, reason: "signed-out" };
    const pending = state.queue
      .list()
      .filter(
        (transfer) =>
          transfer.state === "failed" ||
          transfer.state === "interrupted" ||
          transfer.state === "paused-offline",
      )
      .map((transfer) => transfer.transferId);
    for (const transferId of pending) {
      const result = await this.admitRetry(state, account.userId, transferId);
      if (!result.ok && (result.reason === "flag-off" || result.reason === "signed-out")) {
        return result;
      }
    }
    return { ok: true };
  }

  async clearFinished(): Promise<TransferCommandResult> {
    if (!this.deps.flagOn()) return { ok: false, reason: "flag-off" };
    const account = this.deps.account();
    if (!account) return { ok: false, reason: "signed-out" };
    const state = await this.getState(account.userId);
    if (this.activeUserId !== account.userId) return { ok: false, reason: "signed-out" };
    const failed = state.queue.list().filter((transfer) => transfer.state === "failed");
    if (failed.length === 0) return { ok: true };
    const removable: string[] = [];
    let failure = false;
    for (const transfer of failed) {
      if (!transfer.revisionId) {
        removable.push(transfer.transferId);
        continue;
      }
      try {
        await this.deps.assets.cancelUpload(account.token, transfer.assetId, transfer.revisionId);
        removable.push(transfer.transferId);
      } catch (error) {
        if (isCloudAssetsError(error) && error.kind === "not-available") {
          removable.push(transfer.transferId);
        } else if (isCloudAssetsError(error) && error.kind === "unauthorized") {
          if (!this.deps.flagOn()) return { ok: false, reason: "flag-off" };
          const live = this.deps.account();
          if (!live || live.userId !== account.userId || this.activeUserId !== account.userId) {
            return { ok: false, reason: "signed-out" };
          }
          if (state.queue.markUnauthorized()) {
            await this.persistNow(state);
            this.emitChanged(state);
          }
          return { ok: false, reason: "signed-out" };
        } else {
          failure = true;
        }
      }
      if (!this.deps.flagOn()) return { ok: false, reason: "flag-off" };
      const live = this.deps.account();
      if (!live || live.userId !== account.userId || this.activeUserId !== account.userId) {
        return { ok: false, reason: "signed-out" };
      }
    }
    let removed = 0;
    for (const transferId of removable) {
      const current = state.queue.get(transferId);
      if (current && current.state === "failed" && state.queue.remove(transferId)) removed += 1;
    }
    if (removed > 0) {
      await this.persistNow(state);
      this.emitChanged(state);
      this.schedule(state);
    }
    return failure && removed === 0 ? { ok: false, reason: "unknown" } : { ok: true };
  }

  async subscribe(): Promise<TransferListResult> {
    if (!this.deps.flagOn()) return { ok: false, reason: "flag-off" };
    const account = this.deps.account();
    if (!account) return { ok: true, transfers: [] };
    const state = await this.getState(account.userId);
    if (this.activeUserId !== account.userId) return { ok: true, transfers: [] };
    return { ok: true, transfers: state.queue.list().map(toTransferView) };
  }

  snapshot(): TransferView[] {
    if (!this.deps.flagOn()) return [];
    const state = this.activeUserId ? this.states.get(this.activeUserId) : undefined;
    return state ? state.queue.list().map(toTransferView) : [];
  }

  transferForAsset(assetId: string): LibraryItem["transfer"] | null {
    if (!this.deps.flagOn()) return null;
    const state = this.activeUserId ? this.states.get(this.activeUserId) : undefined;
    const transfer = state?.queue.transferForAsset(assetId);
    if (!transfer) return null;
    const view = toTransferView(transfer);
    return view.progress
      ? { state: view.state, direction: view.direction, progress: view.progress }
      : { state: view.state, direction: view.direction };
  }

  isUploading(workspaceId: string, id: string, assetId: string): boolean {
    if (!this.deps.flagOn()) return false;
    const state = this.activeUserId ? this.states.get(this.activeUserId) : undefined;
    return state?.queue.isUploading(workspaceId, id, assetId) ?? false;
  }

  /** Cancel every active upload of one item before moving it to Trash. */
  async cancelUploadForAsset(workspaceId: string, id: string, assetId: string): Promise<boolean> {
    if (!this.deps.flagOn()) {
      const states = new Map<string, AccountState>();
      for (const state of this.states.values()) states.set(state.userId, state);
      const account = this.deps.account();
      if (account && !states.has(account.userId)) {
        try {
          states.set(account.userId, await this.getState(account.userId));
        } catch {
          // An unreadable store cannot be cleaned; the in-memory queue still is.
        }
      }
      for (const state of states.values()) {
        let changed = false;
        state.admissionMuted = true;
        try {
          for (const transfer of state.queue.list().slice()) {
            if (
              transfer.direction === "upload" &&
              transfer.workspaceId === workspaceId &&
              transfer.assetId === assetId &&
              transfer.state !== "failed"
            ) {
              state.queue.remove(transfer.transferId);
              changed = true;
            }
          }
        } finally {
          state.admissionMuted = false;
        }
        if (changed) await this.persistNow(state);
      }
      return true;
    }
    const account = this.deps.account();
    if (!account || this.activeUserId !== account.userId) return true;
    const state = await this.getState(account.userId);
    if (this.activeUserId !== account.userId) return true;
    const matching = state.queue
      .list()
      .filter(
        (transfer) =>
          transfer.direction === "upload" &&
          transfer.workspaceId === workspaceId &&
          transfer.assetId === assetId &&
          transfer.state !== "failed",
      )
      .map((transfer) => transfer.transferId);
    let ok = true;
    for (const transferId of matching) {
      const result = await this.cancel(transferId);
      if (!result.ok) ok = false;
    }
    return ok && !state.queue.isUploading(workspaceId, id, assetId);
  }
}
