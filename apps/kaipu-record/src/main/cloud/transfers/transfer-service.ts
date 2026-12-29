import { randomUUID } from "node:crypto";
import type { CreateUploadIntent } from "@kaipu/domain/schemas";
import type { StorageUsage } from "@shared/types/cloud-storage";
import type {
  EnqueueUploadResult,
  TransferCommandResult,
  TransferListResult,
  TransferView,
} from "@shared/types/cloud-transfers";
import { isUuid } from "@shared/types/cloud-transfers";
import type { LibraryItem } from "@shared/types/library-item";
import { isPlainItemId } from "../../library/library-vault";
import { isCloudAssetsError, type UploadIntentResult } from "./cloud-assets-client";
import { TransferStore } from "./transfer-store";
import { toTransferView, TransferQueue, type PersistedTransfer } from "./transfer-queue";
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
  /** Validate the local item a renderer named, inside its workspace. */
  inspect(workspaceId: string, localId: string): Promise<EnqueueInspection>;
  /** Resolve the file from the asset id at the start of every attempt (never a stored path). */
  resolve(workspaceId: string, assetId: string): Promise<UploadSourceResolution>;
}

export interface CloudAssetsPort {
  createUploadIntent(token: string, input: CreateUploadIntent): Promise<UploadIntentResult>;
  confirmUpload(token: string, assetId: string, revisionId: string): Promise<unknown>;
  cancelUpload(token: string, assetId: string, revisionId: string): Promise<{ released: boolean }>;
}

export interface CloudTransferServiceDeps {
  account(): { userId: string; token: string } | null;
  onAccountChanged(listener: (userId: string | null) => void): () => void;
  flagOn(): boolean;
  userDataDir: string;
  sources: TransferSourcePort;
  fetchUsage(token: string): Promise<StorageUsage>;
  assets: CloudAssetsPort;
  isInCloud?(userId: string, assetId: string): Promise<boolean> | boolean;
  isOnline?(): boolean;
  offlinePollMs?: number;
  now?(): number;
  random?(): number;
  newId?(): string;
  fetch?: typeof fetch;
  fs?: Partial<UploadRunnerFs>;
  sha256?: (path: string) => Promise<string>;
  onTransfersChanged?(): void;
  onLibraryChanged?(): void;
  onUploadFinished?(): Promise<void> | void;
  log?(message: string, error?: unknown): void;
}

interface AttemptContext {
  transferId: string;
  controller: AbortController;
  cancelRequested: boolean;
  abortKind: "cancel" | "offline" | "account" | null;
  done: Promise<void>;
  resolveDone: () => void;
  settled: boolean;
}

interface AccountState {
  userId: string;
  queue: TransferQueue;
  saveTail: Promise<void>;
  active: AttemptContext | null;
  timer: NodeJS.Timeout | null;
  cancelling: Map<string, Promise<TransferCommandResult>>;
}

/**
 * Main-process owner of the transfer queue: one queue per account, the persistent store, the
 * upload lane scheduler, account switching and the flag gate. No Electron import: main wires IPC
 * around it in `./index.ts`, and tests drive it with fakes.
 */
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

  /** Resolves after the initial account's queue is loaded. */
  ready(): Promise<void> {
    return this.readyPromise;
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
    }
  }

  // ── account lifecycle ────────────────────────────────────────────────────────────────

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
      timer: null,
      cancelling: new Map(),
    };
    this.states.set(userId, state);
    return state;
  }

  /**
   * Signing out pauses the old account's queue (kept on disk, never deleted). Signing in loads
   * only that account's file and resumes its auth-paused items; another account never sees it.
   */
  async handleAccountChanged(userId: string | null): Promise<void> {
    if (this.disposed) return;
    const previous = this.activeUserId;
    this.activeUserId = userId;
    if (previous && previous !== userId) {
      const old = this.states.get(previous);
      if (old) {
        this.clearTimer(old);
        if (old.queue.markUnauthorized()) {
          await this.persistNow(old);
          this.emitChanged(old);
        }
        if (old.active) {
          old.active.abortKind = "account";
          old.active.controller.abort();
          // Detach the attempt now so the account's queue can resume cleanly if it comes back
          // before the aborted runner settles; the runner checks state.active and drops its result.
          old.active = null;
        }
      }
    }
    if (!userId) {
      if (previous) this.emitCurrent();
      return;
    }
    const state = await this.getState(userId);
    if (this.activeUserId !== userId) return;
    if (!state.active && state.queue.resumeAfterAuth()) {
      await this.persistNow(state);
      this.emitChanged(state);
    }
    this.schedule(state);
  }

  /** Network state change (Electron `net.isOnline()` is read by the scheduler in production). */
  setOnline(online: boolean): void {
    this.onlineOverride = online;
    const state = this.activeUserId ? this.states.get(this.activeUserId) : undefined;
    if (!state) return;
    if (!online) {
      this.clearTimer(state);
      if (state.active) {
        state.active.abortKind = "offline";
        state.active.controller.abort();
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

  /** The release flag changed: stop scheduling while off; start the lane when it turns on. */
  onFlagChanged(): void {
    if (!this.deps.flagOn()) {
      for (const state of this.states.values()) this.clearTimer(state);
      return;
    }
    const userId = this.activeUserId;
    if (!userId) return;
    void this.getState(userId).then((state) => {
      if (this.activeUserId === userId) this.schedule(state);
    });
  }

  // ── persistence and broadcasts ───────────────────────────────────────────────────────

  private queueChanged(state: AccountState): void {
    void this.persistNow(state);
    this.emitChanged(state);
  }

  private persistNow(state: AccountState): Promise<void> {
    const run = state.saveTail.then(() => this.store.save(state.userId, state.queue.list()));
    state.saveTail = run.then(
      () => undefined,
      (error) => {
        this.log("transfers.persist.failed", error);
      },
    );
    return state.saveTail;
  }

  private emitChanged(state: AccountState): void {
    if (this.activeUserId !== state.userId) return;
    this.deps.onTransfersChanged?.();
    this.deps.onLibraryChanged?.();
  }

  private emitProgress(state: AccountState): void {
    if (this.activeUserId !== state.userId) return;
    this.deps.onTransfersChanged?.();
  }

  private emitCurrent(): void {
    this.deps.onTransfersChanged?.();
    this.deps.onLibraryChanged?.();
  }

  // ── scheduling ───────────────────────────────────────────────────────────────────────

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

  private schedule(state: AccountState): void {
    if (this.disposed) return;
    if (!this.deps.flagOn()) return;
    if (this.activeUserId !== state.userId) return;
    if (state.active) return;
    if (!this.effectiveOnline()) {
      if (this.hasWaitingItems(state)) {
        this.scheduleTimer(state, this.deps.offlinePollMs ?? 5_000);
      }
      return;
    }
    if (state.queue.markOnline()) {
      void this.persistNow(state);
      this.emitChanged(state);
    }
    const now = this.now();
    const next = state.queue.nextRunnable("upload", now);
    if (next) {
      void this.runUpload(state, next);
      return;
    }
    const wakeAt = state.queue.nextWakeAt();
    if (wakeAt !== null) {
      this.scheduleTimer(state, wakeAt - now);
    } else if (this.hasWaitingItems(state)) {
      // Items are paused-offline or cancelling without a timer: retry the offline check.
      if (state.queue.list().some((transfer) => transfer.state === "paused-offline")) {
        this.scheduleTimer(state, this.deps.offlinePollMs ?? 5_000);
      }
    }
  }

  private finishContext(state: AccountState, context: AttemptContext): void {
    if (state.active === context) state.active = null;
    if (!context.settled) {
      context.settled = true;
      context.resolveDone();
    }
  }

  private async runUpload(state: AccountState, transfer: PersistedTransfer): Promise<void> {
    const account = this.deps.account();
    if (!account || account.userId !== state.userId) return;
    const token = account.token;
    const controller = new AbortController();
    let resolveDone!: () => void;
    const done = new Promise<void>((resolve) => (resolveDone = resolve));
    const context: AttemptContext = {
      transferId: transfer.transferId,
      controller,
      cancelRequested: false,
      abortKind: null,
      done,
      resolveDone,
      settled: false,
    };
    state.active = context;

    const id = transfer.transferId;
    const live = () =>
      state.active === context && !context.cancelRequested && context.abortKind === null;
    const hooks: UploadAttemptHooks = {
      setPreparing: () => {
        if (!live()) return;
        state.queue.beginPreparing(id);
        void this.persistNow(state);
      },
      setIntentKey: (key) => {
        if (state.active !== context) return Promise.resolve();
        state.queue.setIntentKey(id, key);
        return this.persistNow(state);
      },
      setRevisionId: (revisionId) => {
        if (state.active !== context) return Promise.resolve();
        state.queue.setRevisionId(id, revisionId);
        return this.persistNow(state);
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
        },
        hooks,
        runnerDeps,
      );
    } catch (error) {
      // Never log the raw error object: it could carry a request URL or ticket detail.
      this.log("transfers.upload.failed", error instanceof Error ? error.name : "unknown");
      result = { kind: "failed", error: "unknown", retryable: false };
    }

    if (state.active !== context) {
      this.finishContext(state, context);
      return;
    }
    if (context.abortKind === "account") {
      this.finishContext(state, context);
      if (this.activeUserId === state.userId) this.schedule(state);
      return;
    }
    if (context.abortKind === "offline") {
      this.finishContext(state, context);
      this.schedule(state);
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
        try {
          await this.deps.onUploadFinished?.();
        } catch (error) {
          this.log("transfers.refresh.failed", error);
        }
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
        // A cancel without a request means the session ended unexpectedly; leave it for Retry.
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

  // ── public commands ──────────────────────────────────────────────────────────────────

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
    const state = await this.getState(account.userId);
    if (this.activeUserId !== account.userId) return { ok: false, reason: "signed-out" };
    if (state.queue.hasUploadFor(input.assetId)) {
      return { ok: false, reason: "already-uploading" };
    }
    if (await this.deps.isInCloud?.(account.userId, input.assetId)) {
      return { ok: false, reason: "already-in-cloud" };
    }
    const inspection = await this.deps.sources.inspect(input.workspaceId, input.localId);
    if (inspection.kind !== "ok") {
      return {
        ok: false,
        reason: inspection.kind === "local-only" ? "local-only" : inspection.kind,
      };
    }
    if (inspection.assetId !== input.assetId) return { ok: false, reason: "asset-mismatch" };

    const transferId = this.nextId();
    state.queue.addUpload({
      transferId,
      assetId: input.assetId,
      localId: input.localId,
      workspaceId: input.workspaceId,
    });
    await this.persistNow(state);
    this.emitChanged(state);
    if (this.activeUserId === state.userId) this.schedule(state);
    return { ok: true, transferId };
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
    }
  }

  private async doCancel(state: AccountState, transferId: string): Promise<TransferCommandResult> {
    const transfer = state.queue.get(transferId);
    if (!transfer) return { ok: true };
    const active = state.active?.transferId === transferId ? state.active : null;
    if (active) {
      active.cancelRequested = true;
      active.abortKind = "cancel";
      state.queue.markCancelling(transferId);
      await this.persistNow(state);
      this.emitChanged(state);
      active.controller.abort();
      await active.done;
    } else if (transfer.revisionId) {
      state.queue.markCancelling(transferId);
      await this.persistNow(state);
      this.emitChanged(state);
    }

    const current = state.queue.get(transferId);
    if (!current) return { ok: true };
    const account = this.deps.account();
    if (!account || account.userId !== state.userId) return { ok: false, reason: "signed-out" };
    if (!current.revisionId) {
      state.queue.remove(transferId);
      await this.persistNow(state);
      this.emitChanged(state);
      return { ok: true };
    }
    try {
      await this.deps.assets.cancelUpload(account.token, current.assetId, current.revisionId);
      state.queue.remove(transferId);
      await this.persistNow(state);
      this.emitChanged(state);
      return { ok: true };
    } catch (error) {
      if (isCloudAssetsError(error)) {
        if (error.kind === "unauthorized") {
          state.queue.markUnauthorized();
          await this.persistNow(state);
          this.emitChanged(state);
          return { ok: false, reason: "signed-out" };
        }
        if (error.kind === "not-available") {
          // The server no longer has the reservation (404): treat it as already cancelled.
          state.queue.remove(transferId);
          await this.persistNow(state);
          this.emitChanged(state);
          return { ok: true };
        }
      }
      const stillThere = state.queue.get(transferId);
      if (stillThere) {
        state.queue.attemptFailed(transferId, "network", { retryable: false });
        await this.persistNow(state);
        this.emitChanged(state);
      }
      return { ok: false, reason: "unknown" };
    }
  }

  async retry(transferId: unknown): Promise<TransferCommandResult> {
    if (!this.deps.flagOn()) return { ok: false, reason: "flag-off" };
    const account = this.deps.account();
    if (!account) return { ok: false, reason: "signed-out" };
    if (!isUuid(transferId)) return { ok: false, reason: "invalid-id" };
    const state = await this.getState(account.userId);
    if (this.activeUserId !== account.userId) return { ok: false, reason: "signed-out" };
    if (!state.queue.get(transferId)) return { ok: false, reason: "not-found" };
    if (!state.queue.retry(transferId)) return { ok: false, reason: "not-retryable" };
    await this.persistNow(state);
    this.emitChanged(state);
    this.schedule(state);
    return { ok: true };
  }

  async retryAllPending(): Promise<TransferCommandResult> {
    if (!this.deps.flagOn()) return { ok: false, reason: "flag-off" };
    const account = this.deps.account();
    if (!account) return { ok: false, reason: "signed-out" };
    const state = await this.getState(account.userId);
    if (this.activeUserId !== account.userId) return { ok: false, reason: "signed-out" };
    if (state.queue.retryAllPending() > 0) {
      await this.persistNow(state);
      this.emitChanged(state);
      this.schedule(state);
    }
    return { ok: true };
  }

  async clearFinished(): Promise<TransferCommandResult> {
    if (!this.deps.flagOn()) return { ok: false, reason: "flag-off" };
    const account = this.deps.account();
    if (!account) return { ok: false, reason: "signed-out" };
    const state = await this.getState(account.userId);
    if (state.queue.clearFinished() > 0) {
      await this.persistNow(state);
      this.emitChanged(state);
    }
    return { ok: true };
  }

  async subscribe(): Promise<TransferListResult> {
    if (!this.deps.flagOn()) return { ok: false, reason: "flag-off" };
    const account = this.deps.account();
    if (!account) return { ok: true, transfers: [] };
    const state = await this.getState(account.userId);
    if (this.activeUserId !== account.userId) return { ok: true, transfers: [] };
    return { ok: true, transfers: state.queue.list().map(toTransferView) };
  }

  /** Synchronous safe snapshot for the `transfers:changed` broadcast (never carries secrets). */
  snapshot(): TransferView[] {
    if (!this.deps.flagOn()) return [];
    const state = this.activeUserId ? this.states.get(this.activeUserId) : undefined;
    return state ? state.queue.list().map(toTransferView) : [];
  }

  /** What `LibraryItem.transfer` shows for an asset of the signed-in account. */
  transferForAsset(assetId: string): LibraryItem["transfer"] | null {
    const state = this.activeUserId ? this.states.get(this.activeUserId) : undefined;
    const transfer = state?.queue.transferForAsset(assetId);
    if (!transfer) return null;
    const view = toTransferView(transfer);
    return view.progress ? { state: view.state, progress: view.progress } : { state: view.state };
  }

  /** Whether an upload holds this item (Trash, move and rename ask through `holds.ts`). */
  isUploading(workspaceId: string, id: string, assetId: string): boolean {
    const state = this.activeUserId ? this.states.get(this.activeUserId) : undefined;
    return state?.queue.isUploading(workspaceId, id, assetId) ?? false;
  }
}
