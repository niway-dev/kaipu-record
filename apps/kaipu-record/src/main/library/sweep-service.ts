// Rationale and contracts: features/library-sweep.md
import { randomUUID } from "node:crypto";
import { withLock } from "./atomic-write";
import { withItemLock } from "./item-lock";
import { LibraryVault } from "./library-vault";
import { VaultTrash } from "./vault-trash";
import { sha256FileBase64 } from "./content-hash";
import { isUuid } from "@shared/types/cloud-transfers";
import type { EnqueueUploadResult, TransferCommandResult } from "@shared/types/cloud-transfers";
import { SWEEP_KEEP_MS } from "@shared/types/library-sweep";
import {
  SWEEP_APPLY_ACTIONS,
  type SweepApplyAction,
  type SweepApplyDecision,
  type SweepApplyResult,
  type SweepAppliedItem,
  type SweepFailedItem,
  type SweepHash,
  type SweepHashRequest,
  type SweepHashResult,
  type SweepRestoredItem,
  type SweepUndoFailure,
  type SweepUndoResult,
  type SweepFinalizeResult,
  type SweepBeginResult,
} from "@shared/types/library-sweep";
import type { TrashRestoreOutcome } from "@shared/types/library-trash";

export interface SweepTransferBridge {
  enqueueUpload(input: {
    workspaceId: string;
    localId: string;
    assetId: string;
  }): Promise<EnqueueUploadResult>;
  cancel(transferId: string): Promise<TransferCommandResult>;
}

export interface SweepServiceDeps {
  active(): { id: string; path: string };
  vaultFor(workspaceId: string, path: string): LibraryVault;
  trashFor(workspaceId: string, path: string): Promise<VaultTrash>;
  account(): { userId: string; token: string } | null;
  transfers?: SweepTransferBridge;
  isInCloud(userId: string, assetId: string): Promise<boolean | null> | boolean | null;
  currentCloudRevision?(userId: string, assetId: string): Promise<string | null>;
  deleteCloudCopy(userId: string, assetId: string): Promise<"deleted" | "wait" | "retry">;
  hashLimit?: number;
  now?(): number;
  newId?(): string;
  hashFile?(path: string, signal?: AbortSignal): Promise<string>;
  log?(message: string, error?: unknown): void;
}

interface BatchItem {
  assetId: string;
  action: SweepApplyAction;
  entryId?: string;
  immediate?: boolean;
  localId?: string;
  previous: { favorite?: boolean; sweepKeptUntil?: number };
  changedFavorite?: boolean;
  changedKeptUntil?: boolean;
}

interface BatchUpload {
  assetId: string;
  localId: string;
  transferId: string;
  completed: boolean;
  createdCloudAsset: boolean;
  revisionId: string | null;
}

interface PendingBatch {
  batchId: string;
  workspaceId: string;
  directory: string;
  userId: string | null;
  windowId: number | null;
  items: BatchItem[];
  immediateEntryIds: string[];
  uploads: BatchUpload[];
}

export interface UploadCompletion {
  userId: string;
  transferId: string;
  assetId: string;
  workspaceId: string;
  createdCloudAsset?: boolean;
  revisionId?: string | null;
}

const SWEEP_LOCK = "sweep-session:service";
const DEFAULT_HASH_LIMIT = 32;

function isApplyAction(value: unknown): value is SweepApplyAction {
  return typeof value === "string" && (SWEEP_APPLY_ACTIONS as readonly string[]).includes(value);
}

function parseDecisions(input: unknown): SweepApplyDecision[] {
  if (!Array.isArray(input)) throw new Error("sweep: decisions must be an array");
  const out: SweepApplyDecision[] = [];
  for (const raw of input) {
    if (!raw || typeof raw !== "object") throw new Error("sweep: invalid decision");
    const record = raw as Record<string, unknown>;
    const assetId = record["assetId"];
    const action = record["action"];
    if (typeof assetId !== "string" || assetId.length === 0 || !isApplyAction(action)) {
      throw new Error("sweep: invalid decision");
    }
    out.push({ assetId, action });
  }
  return out;
}

export class SweepService {
  private readonly batches = new Map<string, PendingBatch>();
  private readonly hashSessions = new Map<string, AbortController>();
  private readonly applyOperations = new Set<Promise<void>>();
  private readonly completedBeforeRegistration = new Map<string, UploadCompletion>();
  private readonly now: () => number;
  private readonly newId: () => string;
  private readonly hashFile: (path: string, signal?: AbortSignal) => Promise<string>;
  private readonly log: (message: string, error?: unknown) => void;

  constructor(private readonly deps: SweepServiceDeps) {
    this.now = deps.now ?? (() => Date.now());
    this.newId = deps.newId ?? (() => randomUUID());
    this.hashFile = deps.hashFile ?? sha256FileBase64;
    this.log = deps.log ?? ((message, error) => console.error(message, error));
  }

  noteUploadCompleted(info: UploadCompletion): void {
    let matched = false;
    for (const batch of this.batches.values()) {
      if (batch.workspaceId !== info.workspaceId || batch.userId !== info.userId) continue;
      for (const upload of batch.uploads) {
        if (upload.transferId === info.transferId && upload.assetId === info.assetId) {
          upload.completed = true;
          upload.createdCloudAsset = info.createdCloudAsset === true;
          upload.revisionId = info.revisionId ?? null;
          matched = true;
        }
      }
    }
    if (!matched && this.applyOperations.size > 0) {
      this.completedBeforeRegistration.set(info.transferId, info);
    }
  }

  hasPendingApply(): boolean {
    return this.applyOperations.size > 0;
  }

  async waitForApply(): Promise<void> {
    while (this.applyOperations.size > 0) {
      await Promise.all(this.applyOperations);
    }
  }

  private async patchByAsset(
    vault: LibraryVault,
    workspaceId: string,
    assetId: string,
    patch: { favorite?: boolean | null; sweepKeptUntil?: number | null },
  ): Promise<{ id: string; previous: { favorite?: boolean; sweepKeptUntil?: number } } | null> {
    const id = await vault.resolveAssetId(assetId).catch(() => null);
    if (id === null) return null;
    return withItemLock(workspaceId, id, () => vault.patchSweepFields(assetId, patch));
  }

  async apply(
    input: unknown,
    options: { windowId?: number | null; isSenderAlive?: () => boolean } = {},
  ): Promise<SweepApplyResult> {
    const decisions = parseDecisions(input);
    const run = withLock(SWEEP_LOCK, async () => {
      const ws = this.deps.active();
      const vault = this.deps.vaultFor(ws.id, ws.path);
      const trash = await this.deps.trashFor(ws.id, ws.path);
      const account = this.deps.account();
      const userId = account?.userId ?? null;
      const now = this.now();
      const batchId = this.newId();
      const batch: PendingBatch = {
        batchId,
        workspaceId: ws.id,
        directory: ws.path,
        userId,
        windowId: options.windowId ?? null,
        items: [],
        immediateEntryIds: [],
        uploads: [],
      };
      const applied: SweepAppliedItem[] = [];
      const failed: SweepFailedItem[] = [];
      const seen = new Set<string>();
      const uploadsToQueue: Array<{
        assetId: string;
        localId: string;
        applied: SweepAppliedItem;
      }> = [];

      for (const decision of decisions) {
        const { assetId, action } = decision;
        if (seen.has(assetId)) {
          failed.push({ assetId, action, reason: "invalid-decision" });
          continue;
        }
        seen.add(assetId);
        try {
          if (action === "trash" || action === "deleteNow") {
            const id = await vault.resolveAssetId(assetId).catch(() => null);
            if (id === null) {
              failed.push({ assetId, action, reason: "not-found" });
              continue;
            }
            const [outcome] = await trash.trashItems(
              [{ id, assetId, workspaceId: ws.id }],
              action === "deleteNow" ? "immediate-delete" : "trash",
              action === "deleteNow" ? { deferFinalize: true } : {},
            );
            if (outcome?.ok) {
              const entryId = outcome.entryId;
              applied.push({ assetId, action, ...(entryId ? { entryId } : {}) });
              batch.items.push({
                assetId,
                action,
                ...(entryId ? { entryId } : {}),
                immediate: action === "deleteNow",
                previous: {},
              });
              if (action === "deleteNow" && entryId) batch.immediateEntryIds.push(entryId);
            } else {
              failed.push({ assetId, action, reason: outcome?.reason ?? "failed" });
            }
            continue;
          }
          if (action === "keep") {
            const result = await this.patchByAsset(vault, ws.id, assetId, {
              sweepKeptUntil: now + SWEEP_KEEP_MS,
            });
            if (!result) {
              failed.push({ assetId, action, reason: "not-found" });
              continue;
            }
            applied.push({ assetId, action });
            batch.items.push({
              assetId,
              action,
              localId: result.id,
              previous: result.previous,
              changedKeptUntil: true,
            });
            continue;
          }
          const cloudPresence =
            action === "cloud" && userId !== null
              ? await Promise.resolve(this.deps.isInCloud(userId, assetId)).catch(() => null)
              : null;
          const result = await this.patchByAsset(vault, ws.id, assetId, { favorite: true });
          if (!result) {
            failed.push({ assetId, action, reason: "not-found" });
            continue;
          }
          const appliedItem: SweepAppliedItem = { assetId, action };
          if (action === "cloud") {
            if (cloudPresence === true) appliedItem.favoriteOnly = true;
            else if (cloudPresence !== false) {
              appliedItem.favoriteOnly = true;
              appliedItem.uploadError = userId === null ? "signed-out" : "unknown";
            }
          }
          applied.push(appliedItem);
          batch.items.push({
            assetId,
            action,
            localId: result.id,
            previous: result.previous,
            changedFavorite: true,
          });
          if (action === "cloud" && cloudPresence === false) {
            uploadsToQueue.push({ assetId, localId: result.id, applied: appliedItem });
          }
        } catch (error) {
          this.log("sweep.item.failed", error);
          failed.push({ assetId, action, reason: "failed" });
        }
      }

      if (batch.items.length > 0) this.batches.set(batchId, batch);
      for (const item of uploadsToQueue) {
        if (!this.deps.transfers) {
          item.applied.favoriteOnly = true;
          item.applied.uploadError = "flag-off";
          continue;
        }
        if (userId === null) {
          item.applied.favoriteOnly = true;
          item.applied.uploadError = "signed-out";
          continue;
        }
        try {
          const result = await this.deps.transfers.enqueueUpload({
            workspaceId: ws.id,
            localId: item.localId,
            assetId: item.assetId,
          });
          if (result.ok) {
            item.applied.transferId = result.transferId;
            const upload: BatchUpload = {
              assetId: item.assetId,
              localId: item.localId,
              transferId: result.transferId,
              completed: false,
              createdCloudAsset: false,
              revisionId: null,
            };
            const early = this.completedBeforeRegistration.get(result.transferId);
            if (early) {
              this.completedBeforeRegistration.delete(result.transferId);
              upload.completed = true;
              upload.createdCloudAsset = early.createdCloudAsset === true;
              upload.revisionId = early.revisionId ?? null;
            }
            batch.uploads.push(upload);
          } else {
            item.applied.favoriteOnly = true;
            item.applied.uploadError = result.reason;
          }
        } catch (error) {
          this.log("sweep.upload.failed", error);
          item.applied.favoriteOnly = true;
          item.applied.uploadError = "unknown";
        }
      }

      if (batch.items.length > 0 && options.isSenderAlive && !options.isSenderAlive()) {
        await this.finalizeBatch(batch);
        this.batches.delete(batchId);
      }
      this.completedBeforeRegistration.clear();
      return { batchId, applied, failed };
    });
    const tracked = run.then(
      () => undefined,
      () => undefined,
    );
    this.applyOperations.add(tracked);
    void tracked.finally(() => this.applyOperations.delete(tracked));
    return run;
  }

  private boundRefusal(batch: PendingBatch): "foreign-workspace" | "foreign-account" | null {
    if (batch.workspaceId !== this.deps.active().id) return "foreign-workspace";
    const userId = this.deps.account()?.userId ?? null;
    if (batch.userId !== userId) return "foreign-account";
    return null;
  }

  async undo(batchId: unknown): Promise<SweepUndoResult> {
    if (!isUuid(batchId)) return { ok: false, batchId: String(batchId ?? ""), reason: "not-found" };
    return withLock(SWEEP_LOCK, async () => {
      const batch = this.batches.get(batchId);
      if (!batch) return { ok: false, batchId, reason: "not-found" };
      const refusal = this.boundRefusal(batch);
      if (refusal) return { ok: false, batchId, reason: refusal };
      const trash = await this.deps.trashFor(batch.workspaceId, batch.directory);
      const vault = this.deps.vaultFor(batch.workspaceId, batch.directory);
      const restored: SweepRestoredItem[] = [];
      const failed: SweepUndoFailure[] = [];

      const remainingUploads: BatchUpload[] = [];
      for (const upload of batch.uploads) {
        let keep = false;
        if (!upload.completed && this.deps.transfers) {
          let result: TransferCommandResult | null = null;
          try {
            result = await this.deps.transfers.cancel(upload.transferId);
          } catch {
            result = null;
          }
          if (!result?.ok && result?.reason !== "not-found") {
            failed.push({
              assetId: upload.assetId,
              action: "cloud",
              reason: "upload-cancel-failed",
            });
            keep = true;
          }
        }
        if (!keep && upload.completed) {
          if (!upload.createdCloudAsset || !upload.revisionId || !batch.userId) {
            failed.push({
              assetId: upload.assetId,
              action: "cloud",
              reason: "cloud-origin-unproven",
            });
          } else {
            let current: string | null | undefined;
            try {
              if (!this.deps.currentCloudRevision) throw new Error("unavailable");
              current = await this.deps.currentCloudRevision(batch.userId, upload.assetId);
            } catch {
              failed.push({
                assetId: upload.assetId,
                action: "cloud",
                reason: "cloud-origin-unproven",
              });
              keep = true;
            }
            if (current !== undefined) {
              if (current !== upload.revisionId) {
                failed.push({
                  assetId: upload.assetId,
                  action: "cloud",
                  reason: "cloud-origin-unproven",
                });
              } else {
                const outcome = await this.deps
                  .deleteCloudCopy(batch.userId, upload.assetId)
                  .catch(() => "retry" as const);
                if (outcome !== "deleted") {
                  failed.push({
                    assetId: upload.assetId,
                    action: "cloud",
                    reason: "cloud-delete-failed",
                  });
                  keep = true;
                }
              }
            }
          }
        }
        if (keep) remainingUploads.push(upload);
      }

      const remainingItems: BatchItem[] = [];
      const settledImmediate = new Set<string>();
      for (const item of batch.items) {
        if (item.action === "trash" || item.action === "deleteNow") {
          if (!item.entryId) {
            failed.push({ assetId: item.assetId, action: item.action, reason: "not-found" });
            continue;
          }
          let outcome: TrashRestoreOutcome;
          try {
            outcome = await trash.restoreEntry(item.entryId);
          } catch {
            outcome = { entryId: item.entryId, ok: false, reason: "failed" };
          }
          if (outcome.ok) {
            restored.push({
              assetId: item.assetId,
              action: item.action,
              ...(outcome.id ? { id: outcome.id } : {}),
              entryId: item.entryId,
              ...(outcome.renamed !== undefined ? { renamed: outcome.renamed } : {}),
            });
            if (item.action === "deleteNow") settledImmediate.add(item.entryId);
            continue;
          }
          failed.push({
            assetId: item.assetId,
            action: item.action,
            reason:
              outcome.reason === "already-live"
                ? "already-live"
                : outcome.reason === "evicted"
                  ? "evicted"
                  : outcome.reason === "not-found"
                    ? "not-found"
                    : "failed",
          });
          if (item.action === "deleteNow") {
            const demoted = await trash.demoteDeferredEntry(item.entryId).catch(() => false);
            if (demoted) {
              settledImmediate.add(item.entryId);
            } else {
              remainingItems.push(item);
            }
          } else {
            remainingItems.push(item);
          }
          continue;
        }
        const patch: { favorite?: boolean | null; sweepKeptUntil?: number | null } = {};
        if (item.changedFavorite) {
          patch.favorite = item.previous.favorite === undefined ? null : item.previous.favorite;
        }
        if (item.changedKeptUntil) {
          patch.sweepKeptUntil =
            item.previous.sweepKeptUntil === undefined ? null : item.previous.sweepKeptUntil;
        }
        if (Object.keys(patch).length === 0) {
          restored.push({ assetId: item.assetId, action: item.action });
          continue;
        }
        const result = await this.patchByAsset(vault, batch.workspaceId, item.assetId, patch).catch(
          () => null,
        );
        if (result) {
          restored.push({ assetId: item.assetId, action: item.action, id: result.id });
        } else {
          failed.push({ assetId: item.assetId, action: item.action, reason: "not-found" });
          remainingItems.push(item);
        }
      }

      batch.immediateEntryIds = batch.immediateEntryIds.filter((id) => !settledImmediate.has(id));
      batch.items = remainingItems;
      batch.uploads = remainingUploads;
      if (batch.items.length === 0 && batch.uploads.length === 0) this.batches.delete(batchId);
      return { ok: true, batchId, restored, failed };
    });
  }

  private async finalizeBatch(batch: PendingBatch): Promise<string[]> {
    if (batch.immediateEntryIds.length === 0) return [];
    try {
      const trash = await this.deps.trashFor(batch.workspaceId, batch.directory);
      return await trash.finalizeImmediateDeletes(batch.immediateEntryIds);
    } catch (error) {
      this.log("sweep.finalize.failed", error);
      return [];
    }
  }

  async finalize(batchId: unknown): Promise<SweepFinalizeResult> {
    if (!isUuid(batchId)) return { ok: false, reason: "not-found" };
    return withLock(SWEEP_LOCK, async () => {
      const batch = this.batches.get(batchId);
      if (!batch) return { ok: false, reason: "not-found" };
      const refusal = this.boundRefusal(batch);
      if (refusal) return { ok: false, reason: refusal };
      const purged = await this.finalizeBatch(batch);
      this.batches.delete(batchId);
      return { ok: true, purged };
    });
  }

  private async abandonMatching(match: (batch: PendingBatch) => boolean): Promise<number> {
    let finalized = 0;
    for (const batch of this.batches.values()) {
      if (!match(batch)) continue;
      finalized += (await this.finalizeBatch(batch)).length;
      this.batches.delete(batch.batchId);
    }
    return finalized;
  }

  async begin(options: { windowId?: number | null } = {}): Promise<SweepBeginResult> {
    return withLock(SWEEP_LOCK, async () => {
      this.cancelHashes();
      const windowId = options.windowId ?? null;
      const finalized = await this.abandonMatching((batch) =>
        windowId === null ? true : batch.windowId === windowId,
      );
      return { ok: true, finalized };
    });
  }

  async abandonWindow(windowId: number): Promise<number> {
    return withLock(SWEEP_LOCK, async () => {
      this.cancelHashes();
      return this.abandonMatching((batch) => batch.windowId === windowId);
    });
  }

  async abandonAll(_reason?: string): Promise<number> {
    return withLock(SWEEP_LOCK, async () => {
      this.cancelHashes();
      return this.abandonMatching(() => true);
    });
  }

  cancelHashes(sessionId?: string): void {
    if (sessionId !== undefined) {
      this.hashSessions.get(sessionId)?.abort();
      return;
    }
    for (const controller of this.hashSessions.values()) controller.abort();
  }

  async hashCandidates(request: unknown): Promise<SweepHashResult> {
    if (!request || typeof request !== "object") return { ok: false, reason: "invalid" };
    const input = request as Partial<SweepHashRequest>;
    const sessionId = input.sessionId;
    const assetIds = input.assetIds;
    if (
      typeof sessionId !== "string" ||
      sessionId.length === 0 ||
      !Array.isArray(assetIds) ||
      !assetIds.every((assetId) => typeof assetId === "string" && assetId.length > 0)
    ) {
      return { ok: false, reason: "invalid" };
    }
    this.cancelHashes(sessionId);
    const controller = new AbortController();
    this.hashSessions.set(sessionId, controller);
    const workspaces = this.deps.active();
    const vault = this.deps.vaultFor(workspaces.id, workspaces.path);
    const limit = Math.max(1, this.deps.hashLimit ?? DEFAULT_HASH_LIMIT);
    const ids = [...new Set(assetIds)].slice(0, limit);
    const hashes: SweepHash[] = [];
    try {
      for (const assetId of ids) {
        if (controller.signal.aborted) break;
        const id = await vault.resolveAssetId(assetId).catch(() => null);
        if (id === null) continue;
        const item = await vault.describe(id).catch(() => null);
        if (!item || item.metadataIssue || item.evicted === "media" || item.stillCopying) continue;
        if (controller.signal.aborted) break;
        const offloaded = await vault
          .evictedAmong([item.filePath])
          .catch(() => new Set([item.filePath]));
        if (offloaded.has(item.filePath)) continue;
        const sha256 = await this.hashFile(item.filePath, controller.signal).catch(() => null);
        if (sha256 && !controller.signal.aborted) hashes.push({ assetId: item.assetId, sha256 });
      }
    } finally {
      if (this.hashSessions.get(sessionId) === controller) this.hashSessions.delete(sessionId);
    }
    return { ok: true, hashes, cancelled: controller.signal.aborted };
  }

  dispose(): void {
    this.cancelHashes();
    this.hashSessions.clear();
  }
}
