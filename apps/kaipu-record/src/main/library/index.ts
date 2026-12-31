import { lstat, stat } from "node:fs/promises";
import { basename, dirname, extname, join } from "node:path";
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  nativeImage,
  shell,
  type IpcMainInvokeEvent,
} from "electron";
import { IPC_CHANNELS } from "@shared/types";
import type {
  GifSaveMeta,
  ReconcileFixResult,
  RecordingBackfillMeta,
  RenameResult,
  TagSummary,
} from "@shared/types";
import { IMPORTABLE_VIDEO_EXTENSIONS, type ImportVideoResult } from "@shared/import-video";
import { createMainTranslator } from "@kaipu/i18n/main";
import { getAppSettings } from "../infrastructure/settings-store";
import type { AuthHandle } from "../infrastructure/auth-store";
import type { CatalogRefreshResult, LibraryItem } from "@shared/types/library-item";
import { CatalogCache } from "../cloud/catalog-cache";
import { fetchCloudCatalog } from "../cloud/catalog-client";
import { EditorSessions } from "./editor-sessions";
import { LibraryService } from "./library-service";
import { LibraryVault, isPlainItemId } from "./library-vault";
import { resolveDownloadFile } from "./download-file";
import { loadDeviceId, VaultTagRepository, type TagRepository } from "./tag-repository";
import { isTagColor } from "@kaipu/domain/constants";
import { saveGif } from "./gif-save";
import { importVideoFiles, type ImportVideoDeps } from "./import-video";
import { DRAG_PLACEHOLDER_ICON_PNG, createDragCopy, dragRoot } from "./drag-copies";
import { dragLedger } from "./drag-ledger";
import { withItemLock } from "./item-lock";
import { friendlyDragName } from "./drag-name";
import {
  activeEvictionProbe,
  activeStagingDir,
  activeScratch,
  activeWorkspace,
  onActiveWorkspaceCommitted,
  ownsLegacyCloud,
  workspaceFolders,
  workspaceGate,
} from "../workspaces";
import { scratchDrag } from "../workspaces/sync-state";
import { registerVideoEditSessionHandlers } from "./video-edit-session";
import { MaintenanceError, vaultActivity, type ActivityKind } from "./vault-activity";
import { skipPaths } from "./vault-reconcile";
import { EvictedDownloadService } from "./evicted-download-service";
import { readSizes, spawnReader } from "./evicted-download";
import { HiddenTrashScanTracker, type HiddenTrashFolder } from "./hidden-trash-scan";
import { evictions } from "./eviction-gate";
import { appShutdown } from "../app-shutdown";
import { isTrashEntryId, type TrashItemRef, type TrashKind } from "@shared/types/library-trash";
import {
  VaultTrash,
  hiddenTrashAssetIds,
  pendingCloudRetryCountAcross,
  trashCloudRetryDelayMs,
  trashDirectoryExists,
  trashThumbnailPath,
  type TrashDeps,
} from "./vault-trash";
import { cancelItemUpload, isItemUploading } from "../cloud/transfers/holds";
import { deleteCloudCopy, getCloudAsset } from "../cloud/transfers/cloud-assets-client";
import type { CloudTransferService } from "../cloud/transfers/transfer-service";
import { TrashCloudDeleter } from "../cloud/trash-cloud-delete";
import { SweepService } from "./sweep-service";
import { librarySweepEnabled, reportLibrarySweepFlag } from "./sweep-flag";
import { onPageGone } from "../renderer-lifetime";

const TRASH_PURGE_INTERVAL_MS = 24 * 60 * 60 * 1000;
const deviceIdPromises = new Map<string, Promise<string>>();
let trashInitialized = false;
let trashListenerInstalled = false;
let trashRecoveryKey: string | null = null;
let trashRecoveryPromise: Promise<void> | null = null;
let trashInitPromise: Promise<void> | null = null;

interface TrashCloudRuntime {
  auth: AuthHandle;
  serverUrl: string;
  cache: CatalogCache;
}

let trashCloudRuntime: TrashCloudRuntime | null = null;
let trashCloudDelete: NonNullable<TrashDeps["cloudDelete"]> | null = null;
let cloudRetryTimer: NodeJS.Timeout | null = null;
let cloudRetryAttempt = 0;
const HIDDEN_TRASH_SCAN_TIMEOUT_MS = 1_500;
const hiddenTrashTracker = new HiddenTrashScanTracker({
  timeoutMs: HIDDEN_TRASH_SCAN_TIMEOUT_MS,
  onChanged: () => broadcastLibraryChanged(),
  scanFolder: async (folder: HiddenTrashFolder): Promise<ReadonlySet<string> | null> => {
    try {
      const info = await stat(folder.path);
      if (!info.isDirectory()) return null;
    } catch {
      return null;
    }
    try {
      const trashInfo = await lstat(join(folder.path, ".kaipu", "trash"));
      if (!trashInfo.isDirectory() || trashInfo.isSymbolicLink()) return new Set<string>();
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | null)?.code;
      if (code === "ENOENT" || code === "ENOTDIR") return new Set<string>();
      return null;
    }
    return hiddenTrashAssetIds(new LibraryVault(folder.path, folder.id));
  },
});

async function hiddenTrashAssetIdsAcrossRegistered(): Promise<ReadonlySet<string>> {
  const results = await Promise.all(
    registeredFolders().map((folder) => hiddenTrashTracker.hiddenIdsForFolder(folder)),
  );
  const hidden = new Set<string>();
  for (const ids of results) {
    for (const id of ids) hidden.add(id);
  }
  return hidden;
}

function configureTrashCloud(auth: AuthHandle, serverUrl: string, cache: CatalogCache): void {
  trashCloudRuntime = { auth, serverUrl, cache };
  const deleter = new TrashCloudDeleter({
    account: auth.getCurrentAccount,
    deleteCloudCopy: (token, assetId) => deleteCloudCopy({ serverUrl }, token, assetId),
  });
  trashCloudDelete = async (userId, assetId) => {
    const outcome = await deleter.delete(userId, assetId);
    if (outcome === "deleted") {
      await cache.removeEntry(userId, assetId).catch(() => undefined);
      broadcastLibraryChanged();
    }
    return outcome;
  };
}

function cloudTrashDeps(): Pick<TrashDeps, "cloudOwnerFor" | "cloudDelete" | "cloudUser"> {
  const runtime = trashCloudRuntime;
  if (!runtime || !trashCloudDelete) return {};
  const cloudDelete = trashCloudDelete;
  return {
    cloudUser: () => runtime.auth.getCurrentAccount()?.userId ?? null,
    cloudOwnerFor: async (assetId) => {
      const account = runtime.auth.getCurrentAccount();
      if (!account) return null;
      const entries = await runtime.cache.read(account.userId).catch(() => null);
      return entries?.some((entry) => entry.assetId === assetId) ? account.userId : null;
    },
    cloudDelete,
  };
}

function registeredFolders(): Array<{ id: string; path: string }> {
  const folders = typeof workspaceFolders === "function" ? workspaceFolders() : [];
  if (folders.length > 0) return folders;
  const active = activeWorkspace();
  return [{ id: active.id, path: active.path }];
}

async function trashForFolder(
  folder: { id: string; path: string },
  activeTrash?: VaultTrash,
  activeId?: string,
): Promise<VaultTrash> {
  if (activeTrash && activeId === folder.id) return activeTrash;
  return new VaultTrash(new LibraryVault(folder.path, folder.id), {
    workspaceId: folder.id,
    deviceId: await trashDeviceId(app.getPath("userData")),
    ...cloudTrashDeps(),
  });
}

async function pendingRetryableAcrossWorkspaces(
  activeTrash?: VaultTrash,
  activeId?: string,
): Promise<number> {
  const trashes: VaultTrash[] = [];
  for (const folder of registeredFolders()) {
    try {
      trashes.push(await trashForFolder(folder, activeTrash, activeId));
    } catch {
      // A disconnected or unreadable workspace waits for its next availability check.
    }
  }
  return pendingCloudRetryCountAcross(trashes);
}

async function syncTrashCloudRetry(trash: VaultTrash): Promise<void> {
  const retryable = await pendingRetryableAcrossWorkspaces(trash, activeWorkspace().id).catch(
    () => 0,
  );
  scheduleTrashCloudRetry(retryable);
}

function scheduleTrashCloudRetry(retryable: number): void {
  if (retryable <= 0) {
    cloudRetryAttempt = 0;
    if (cloudRetryTimer) {
      clearTimeout(cloudRetryTimer);
      cloudRetryTimer = null;
    }
    return;
  }
  if (cloudRetryTimer) return;
  const timer = setTimeout(() => {
    if (cloudRetryTimer === timer) cloudRetryTimer = null;
    cloudRetryAttempt += 1;
    void runTrashCloudRetry();
  }, trashCloudRetryDelayMs(cloudRetryAttempt));
  timer.unref?.();
  cloudRetryTimer = timer;
}

async function runTrashCloudRetry(): Promise<void> {
  const active = activeWorkspace();
  let removed = 0;
  let retryable = 0;
  try {
    await workspaceGate().runActive(active.id, () =>
      vaultActivity.run("library", async () => {
        if (!(await trashDirectoryExists(active.path))) return;
        const trash = new VaultTrash(currentVault(), {
          workspaceId: active.id,
          deviceId: await trashDeviceId(app.getPath("userData")),
          ...cloudTrashDeps(),
        });
        const result = await trash.retryPendingCloudDeletes();
        removed += result.removed.length;
        retryable += result.retryable;
      }),
    );
  } catch (error) {
    console.error("[trash] cloud delete retry failed", error);
    retryable += 1;
  }
  for (const folder of registeredFolders()) {
    if (folder.id === active.id || folder.path === active.path) continue;
    try {
      await workspaceGate().run(workspaceGate().stamp, () =>
        vaultActivity.run("library", async () => {
          if (!(await trashDirectoryExists(folder.path))) return;
          const trash = await trashForFolder(folder);
          const result = await trash.retryPendingCloudDeletes();
          removed += result.removed.length;
          retryable += result.retryable;
        }),
      );
    } catch {
      retryable += 1;
    }
  }
  if (removed > 0) broadcastLibraryChanged();
  if (retryable === 0) cloudRetryAttempt = 0;
  scheduleTrashCloudRetry(retryable);
}

function trashDeviceId(userDataDir: string): Promise<string> {
  const existing = deviceIdPromises.get(userDataDir);
  if (existing) return existing;
  const promise = loadDeviceId(userDataDir).catch((error: unknown) => {
    deviceIdPromises.delete(userDataDir);
    throw error;
  });
  deviceIdPromises.set(userDataDir, promise);
  return promise;
}

function activeTrashKey(): string {
  return `${activeWorkspace().id}:${workspaceGate().stamp.generation}`;
}

async function runTrashSweep(
  active: ReturnType<typeof activeWorkspace>,
  mode: "recover" | "aged",
): Promise<boolean> {
  let changed = false;
  let completed = true;
  let pendingCloudRetryable = 0;
  let retryScanCompleted = false;
  try {
    await workspaceGate().runActive(active.id, () =>
      vaultActivity.run("library", async () => {
        const trash = new VaultTrash(currentVault(), {
          workspaceId: active.id,
          deviceId: await trashDeviceId(app.getPath("userData")),
          ...cloudTrashDeps(),
        });
        if (mode === "recover") {
          const recovered = await trash.recover();
          changed = recovered.touched.length > 0;
          if (recovered.failed.length > 0) completed = false;
          const purged = await trash.purgeImmediateDeletes(Date.now());
          changed = purged.length > 0 || changed;
        } else {
          changed = (await trash.purgeExpired(Date.now())).length > 0;
        }
        pendingCloudRetryable = await pendingRetryableAcrossWorkspaces(trash, active.id);
        retryScanCompleted = true;
      }),
    );
  } catch (error) {
    completed = false;
    console.error(`[trash] ${mode} sweep failed`, error);
  }
  if (mode === "aged") {
    for (const folder of registeredFolders()) {
      if (folder.id === active.id || folder.path === active.path) continue;
      try {
        await workspaceGate().run(workspaceGate().stamp, () =>
          vaultActivity.run("library", async () => {
            if (!(await trashDirectoryExists(folder.path))) return;
            const trash = await trashForFolder(folder);
            if ((await trash.purgeExpired(Date.now())).length > 0) changed = true;
          }),
        );
      } catch (error) {
        console.error(`[trash] aged sweep of "${folder.id}" failed`, error);
      }
    }
    try {
      pendingCloudRetryable = await workspaceGate().run(workspaceGate().stamp, () =>
        vaultActivity.run("library", async () => pendingRetryableAcrossWorkspaces()),
      );
      retryScanCompleted = true;
    } catch {
      // A switch or maintenance holds the scan for the next sweep.
    }
  }
  if (changed) broadcastLibraryChanged();
  if (retryScanCompleted) scheduleTrashCloudRetry(pendingCloudRetryable);
  return completed;
}

export function sweepAgedTrash(): Promise<boolean> {
  return runTrashSweep(activeWorkspace(), "aged");
}

function beginTrashRecovery(): Promise<void> {
  const active = activeWorkspace();
  const key = `${active.id}:${workspaceGate().stamp.generation}`;
  let promise!: Promise<void>;
  promise = runTrashSweep(active, "recover").then((completed) => {
    if (!completed && trashRecoveryPromise === promise) {
      trashRecoveryKey = null;
      trashRecoveryPromise = null;
    }
  });
  trashRecoveryKey = key;
  trashRecoveryPromise = promise;
  return promise;
}

async function ensureTrashReady(): Promise<void> {
  if (!trashInitialized) return;
  if (trashRecoveryKey === activeTrashKey() && trashRecoveryPromise) {
    return trashRecoveryPromise;
  }
  return beginTrashRecovery();
}

/** A JPEG starts with FFD8FF; the renderer composites it, so main checks before it lands on disk. */
function isJpeg(bytes: Buffer): boolean {
  return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
}

export function broadcast(channel: string, ...args: unknown[]): void {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.webContents.send(channel, ...args);
  }
}

/** Tell every window the library changed (a new item, a new vault folder) so open pages re-list. */
export function broadcastLibraryChanged(): void {
  broadcast(IPC_CHANNELS.libraryChanged);
}

/**
 * A vault bound to the active workspace's folder. Item-scoped handlers call it inside the
 * workspace gate, which holds a switch off until they finish, so one call sees one folder.
 */
export function currentVault(): LibraryVault {
  const active = activeWorkspace();
  // A synced workspace asks which files are evicted, so no URL it hands out downloads one.
  return new LibraryVault(
    active.path,
    active.id,
    undefined,
    activeEvictionProbe(),
    activeStagingDir(),
  );
}

/** The active workspace's folder. */
function vaultPath(): string {
  return activeWorkspace().path;
}

/**
 * An item-scoped IPC handler: the preload sends the workspace stamp first, and the call
 * runs only when it names the active workspace and generation (features/workspaces).
 */
export function scoped<A extends unknown[], R>(
  fn: (...args: A) => R | Promise<R>,
): (event: IpcMainInvokeEvent, stamp: unknown, ...args: A) => Promise<R> {
  return (_event, stamp, ...args) => workspaceGate().run(stamp, () => fn(...args));
}

/**
 * An item-scoped handler that also enters the vault: the workspace gate binds it to the
 * active workspace and holds a switch off until it ends (features/workspaces), and inside it one
 * activity lease refuses it while "Check and fix files" runs (NIW2-561).
 */
export function scopedAdmitted<A extends unknown[], R>(
  kind: ActivityKind,
  fn: (...args: A) => R,
): (event: IpcMainInvokeEvent, stamp: unknown, ...args: A) => Promise<Awaited<R>> {
  return scoped((...args: A) =>
    vaultActivity.run(kind, async (): Promise<Awaited<R>> => await fn(...args)),
  );
}

/**
 * NIW2-669: the file of a local item in the current vault, or null when the id is not a plain
 * item id or no file exists for it. `filePath` alone returns a non-existent `.mp4` path for an
 * unknown id, so the existence check is what makes "unknown" come back as null.
 */
async function localRecordingFile(id: string): Promise<string | null> {
  if (!isPlainItemId(id)) return null;
  const file = await currentVault().filePath(id);
  // lstat, not stat: a symlink named like an item must not hand its target to the OS, and a
  // directory is not a recording.
  return lstat(file).then(
    (info) => (info.isFile() ? file : null),
    () => null,
  );
}

/** Absolute path to a recording's real video file in the current vault. */
export async function recordingFilePath(id: string): Promise<string | null> {
  return currentVault().mediaFilePath(id);
}

export async function screenshotFilePath(id: string): Promise<string | null> {
  return currentVault().mediaFilePath(id); // resolves <id>.png, or an outside photo in a synced workspace
}

/** Target of `kaipu-media://trash-thumb/<entryId>`, or null when there is none (features/library-trash). */
export async function trashThumbnailFilePath(entryId: string): Promise<string | null> {
  if (!isTrashEntryId(entryId)) return null;
  // A grid asks for one thumbnail per row: never make each request wait on recovery (a
  // failing sweep would rerun once per row). Recovery runs at start and before Trash lists.
  return trashThumbnailPath(currentVault(), entryId);
}

/** Absolute path to a recording's webcam track (may not exist; features/webcam). */
export function webcamFilePath(id: string): string {
  return currentVault().webcamFilePath(id);
}

/** Absolute path to a recording's thumbnail jpg (may not exist). */
export function thumbnailFilePath(id: string): string {
  return join(vaultPath(), ".kaipu", `${id}.jpg`);
}

export function registerLibraryVaultHandlers(deps: {
  auth: AuthHandle;
  serverUrl: string;
  /** True while a video export is encoding: a rename then keeps the file's name ("busy"). */
  isExportActive: () => boolean;
  /** True while a take is recording: the Trash skips moving items meanwhile. */
  isRecordingActive?: () => boolean;
  /** The active upload transfer of an asset, from the cloud transfer queue. */
  transferFor?: (assetId: string) => LibraryItem["transfer"] | null;
  transfers?: CloudTransferService;
  cache?: CatalogCache;
}): {
  refreshCatalog: (force?: boolean) => Promise<CatalogRefreshResult>;
  waitForSweepApply: () => Promise<void>;
  hasPendingSweepApply: () => boolean;
} {
  const cache = deps.cache ?? new CatalogCache(app.getPath("userData"));
  configureTrashCloud(deps.auth, deps.serverUrl, cache);
  const service = new LibraryService({
    vault: currentVault,
    vaultDir: vaultPath,
    ownsLegacyCloud,
    cache,
    account: deps.auth.getCurrentAccount,
    fetchCatalog: (token) => fetchCloudCatalog({ serverUrl: deps.serverUrl }, token),
    reveal: (path) => shell.showItemInFolder(path),
    trashedAssetIds: () => hiddenTrashAssetIdsAcrossRegistered(),
    ...(deps.transferFor ? { transferFor: deps.transferFor } : {}),
  });

  ipcMain.handle(
    IPC_CHANNELS.listLibraryItems,
    scopedAdmitted("library", () => service.list()),
  );
  // The cloud is optional: this never rejects (the service folds every failure into a
  // result). Only a catalog that really differs re-lists the Library in every window.
  ipcMain.handle(IPC_CHANNELS.refreshCloudCatalog, async (_event, force?: unknown) => {
    const result = await service.refreshCatalog({ force: force === true });
    if (result.ok && result.changed) broadcastLibraryChanged();
    return result;
  });
  // One lease around describe → hash → delete.
  ipcMain.handle(
    IPC_CHANNELS.removeLocalCopy,
    scopedAdmitted("library", async (id: string) => {
      const result = await service.removeLocalCopy(id);
      if (result.ok) broadcastLibraryChanged();
      return result;
    }),
  );
  let sweep!: SweepService;
  // Account changes (sign-in, sign-out, switch) re-list so the previous account's cloud
  // items disappear at once, and kick a refresh for the new one.
  deps.auth.onAccountChanged((userId) => {
    void sweep
      .abandonAll("account")
      .catch((error) => console.error("[sweep] abandon failed", error));
    broadcastLibraryChanged();
    if (userId) {
      // A new account must not wait out the throttle of the previous one.
      void service
        .refreshCatalog({ force: true })
        .then((r) => r.ok && r.changed && broadcastLibraryChanged());
      cloudRetryAttempt = 0;
      void runTrashCloudRetry();
    }
  });

  ipcMain.handle(
    IPC_CHANNELS.listLocalRecordings,
    scopedAdmitted("library", () => currentVault().list()),
  );
  ipcMain.handle(
    IPC_CHANNELS.loadCursorTrack,
    scopedAdmitted("library", (id: string) => currentVault().readCursorTrack(id)),
  );
  // NIW2-560: the video editor holds its source id for its lifetime. Whatever asks for a
  // rename (a toast's Retry survives navigation), the file keeps its name while the item
  // is open there. A window that is destroyed, crashes or reloads releases what it held.
  const editorSessions = new EditorSessions();
  // Serialized with renames (names lock): an editor that opens while a rename is moving
  // the file waits, and loads under the id the rename produced. Item-scoped: it runs
  // inside the workspace gate like every other vault call, so a switch waits for it.
  ipcMain.handle(
    IPC_CHANNELS.editorSessionAcquire,
    (event, stamp: unknown, assetId: unknown, kind?: unknown) =>
      workspaceGate().run(stamp, () =>
        vaultActivity.run("editor", async () => {
          if (typeof assetId !== "string") return null;
          const sender = event.sender;
          const owner = sender.id;
          const sessionKind = kind === "screenshot" ? "screenshot" : "video";
          editorSessions.watch(sender);
          // Captured on arrival: if the window reloads or closes while the request waits for
          // the names lock, the hold is refused instead of outliving the page that asked.
          const generation = editorSessions.generation(owner);
          return currentVault().acquireForEditor(
            assetId,
            (id) =>
              !sender.isDestroyed() &&
              editorSessions.openIfCurrent(owner, generation, id, assetId, sessionKind),
          );
        }),
      ),
  );
  ipcMain.on(IPC_CHANNELS.editorSessionClose, (event, id: unknown) => {
    if (typeof id === "string") editorSessions.close(event.sender.id, id);
  });

  // NIW2-561: "Check and fix files". The scan is read-only; Fix all runs in maintenance
  // mode, and while it waits for the vault to be idle the dialog may cancel it.
  // Both run inside the workspace gate: a switch waits for a scan or a fix to finish, so
  // neither sees two folders, and a stale window's request is refused.
  ipcMain.handle(
    IPC_CHANNELS.libraryReconcileScan,
    scoped(() => service.reconcileScan()),
  );
  let reconcileWait: AbortController | null = null;
  ipcMain.handle(
    IPC_CHANNELS.libraryReconcileFix,
    scoped(async (skip?: unknown): Promise<ReconcileFixResult> => {
      // A second call (another window, a double trigger) must not take the running run's cancel
      // handle: it is answered here and leaves the slot alone.
      if (reconcileWait) return { status: "already-running" };
      const wait = new AbortController();
      reconcileWait = wait;
      try {
        const result = await service.reconcileFix({
          signal: wait.signal,
          onProgress: (progress) => broadcast(IPC_CHANNELS.libraryReconcileProgress, progress),
          isEditing: (id, assetId) => editorSessions.isOpen(id, assetId),
          isUploading: (id, assetId) => isItemUploading(activeWorkspace().id, id, assetId),
          skip: skipPaths(skip),
        });
        if (result.status === "done") broadcastLibraryChanged();
        return result;
      } finally {
        if (reconcileWait === wait) reconcileWait = null;
      }
    }),
  );
  // Only stops the wait: once files are being fixed, the run finishes.
  ipcMain.handle(IPC_CHANNELS.libraryReconcileCancel, () => reconcileWait?.abort());
  vaultActivity.onMaintenanceEnded(() => broadcast(IPC_CHANNELS.libraryMaintenanceEnded));

  // NIW2-560: the file follows the title. An export streams its source over the media
  // protocol for minutes, so while one runs the file keeps its name (the title is saved).
  ipcMain.handle(
    IPC_CHANNELS.renameLocalRecording,
    (event, stamp: unknown, id: unknown, assetId: unknown, title: unknown) =>
      workspaceGate().run(stamp, () =>
        vaultActivity.run("library", async (): Promise<RenameResult> => {
          if (typeof id !== "string" || !isPlainItemId(id)) throw new Error("rename: invalid id");
          if (typeof assetId !== "string" || assetId.length === 0) {
            throw new Error("rename: invalid assetId");
          }
          if (typeof title !== "string") throw new Error("rename: invalid title");
          const owner = event.sender.id;
          const result = await withItemLock(activeWorkspace().id, id, () =>
            currentVault().renameItem({ id, assetId }, title.trim(), {
              isBusy: deps.isExportActive,
              isEditing: (itemId, itemAssetId) => editorSessions.isOpen(itemId, itemAssetId, owner),
              isUploading: (itemId, itemAssetId) =>
                isItemUploading(activeWorkspace().id, itemId, itemAssetId),
            }),
          );
          if (
            result.file === "renamed" ||
            result.file === "kept-old-name" ||
            result.file === "unchanged"
          ) {
            broadcastLibraryChanged();
          }
          return result;
        }),
      ),
  );
  // No broadcast: the stamp only reorders the Editor home, which re-lists on mount.
  ipcMain.handle(
    IPC_CHANNELS.markOpenedInEditor,
    scopedAdmitted("library", (id: string) => currentVault().markOpenedInEditor(id)),
  );
  // Every vault handler below enters under one lease (maintenance mode).
  const handleVault = <A extends unknown[]>(channel: string, fn: (...args: A) => unknown): void =>
    ipcMain.handle(channel, scopedAdmitted("library", fn));
  handleVault(
    IPC_CHANNELS.setFavorite,
    async (id: unknown, assetId: unknown, favorite: unknown): Promise<void> => {
      if (typeof id !== "string" || typeof assetId !== "string" || typeof favorite !== "boolean") {
        throw new Error("favorite: invalid arguments");
      }
      await withItemLock(activeWorkspace().id, id, () =>
        currentVault().setFavorite(id, assetId, favorite),
      );
      broadcastLibraryChanged();
    },
  );
  // Trash entry points wait for the active workspace's recovery before using the Trash.
  const trashForActive = async (): Promise<VaultTrash> => {
    await ensureTrashReady();
    return new VaultTrash(currentVault(), {
      workspaceId: activeWorkspace().id,
      deviceId: await trashDeviceId(app.getPath("userData")),
      isExporting: deps.isExportActive,
      isRecording: deps.isRecordingActive ?? (() => false),
      isOpenInEditor: (id, assetId) => editorSessions.isOpen(id, assetId),
      draggedJustNow: (id) => dragLedger.draggedJustNow(activeWorkspace().id, id),
      isUploading: (id, assetId) => isItemUploading(activeWorkspace().id, id, assetId),
      cancelUpload: (id, assetId) => cancelItemUpload(activeWorkspace().id, id, assetId),
      ...cloudTrashDeps(),
    });
  };
  sweep = new SweepService({
    active: () => {
      const active = activeWorkspace();
      return { id: active.id, path: active.path };
    },
    vaultFor: (workspaceId, path) =>
      workspaceId === activeWorkspace().id && path === activeWorkspace().path
        ? currentVault()
        : new LibraryVault(path, workspaceId),
    trashFor: async (workspaceId, path) => {
      if (workspaceId === activeWorkspace().id && path === activeWorkspace().path) {
        return trashForActive();
      }
      return new VaultTrash(new LibraryVault(path, workspaceId), {
        workspaceId,
        deviceId: await trashDeviceId(app.getPath("userData")),
        ...cloudTrashDeps(),
      });
    },
    account: deps.auth.getCurrentAccount,
    ...(deps.transfers
      ? {
          transfers: {
            enqueueUpload: (input) => deps.transfers!.enqueueUpload(input),
            cancel: (transferId) => deps.transfers!.cancel(transferId),
          },
        }
      : {}),
    isInCloud: async (userId, assetId) => {
      const entries = await cache.read(userId).catch(() => null);
      if (entries === null) return null;
      return entries.some((entry) => entry.assetId === assetId);
    },
    currentCloudRevision: async (userId, assetId) => {
      const account = deps.auth.getCurrentAccount();
      if (!account || account.userId !== userId) throw new Error("sweep: account changed");
      const asset = await getCloudAsset({ serverUrl: deps.serverUrl }, account.token, assetId);
      return asset?.currentRevisionId ?? null;
    },
    deleteCloudCopy: async (userId, assetId) =>
      trashCloudDelete ? trashCloudDelete(userId, assetId) : "wait",
  });
  const unsubscribeSweepUploads = deps.transfers?.onUploadCompleted((info) =>
    sweep.noteUploadCompleted(info),
  );
  appShutdown.register({
    name: "sweep sessions",
    dispose: () => {
      sweep.dispose();
      unsubscribeSweepUploads?.();
    },
  });
  onActiveWorkspaceCommitted(() => {
    void sweep
      .abandonAll("workspace")
      .catch((error) => console.error("[sweep] abandon failed", error));
  });
  ipcMain.on(IPC_CHANNELS.librarySweepFlag, (_event, enabled: unknown) => {
    reportLibrarySweepFlag(enabled === true);
  });
  const trackedSweepSenders = new WeakSet<object>();
  const sweepSenderGenerations = new WeakMap<object, number>();
  const senderGeneration = (sender: object): number => sweepSenderGenerations.get(sender) ?? 0;
  const trackSweepSender = (sender: IpcMainInvokeEvent["sender"] | undefined): void => {
    if (!sender || trackedSweepSenders.has(sender)) return;
    trackedSweepSenders.add(sender);
    if (typeof sender.on !== "function" || typeof sender.once !== "function") return;
    onPageGone(sender, () => {
      sweepSenderGenerations.set(sender, senderGeneration(sender) + 1);
      void sweep
        .abandonWindow(sender.id)
        .catch((error) => console.error("[sweep] abandon window failed", error));
    });
  };
  const sweepSenderAlive = (
    sender: IpcMainInvokeEvent["sender"] | undefined,
    generation: number,
  ): boolean =>
    Boolean(
      sender &&
      senderGeneration(sender) === generation &&
      (typeof sender.isDestroyed !== "function" || !sender.isDestroyed()),
    );
  const sweepArrivalGenerations = new WeakMap<object, number>();
  const handleSweep = <A extends unknown[], R>(
    channel: string,
    fn: (event: IpcMainInvokeEvent, ...args: A) => R | Promise<R>,
    trackSender = false,
  ): void => {
    ipcMain.handle(channel, (event, stamp: unknown, ...args: A) => {
      if (trackSender) trackSweepSender(event.sender);
      if (event && typeof event === "object") {
        sweepArrivalGenerations.set(event, event.sender ? senderGeneration(event.sender) : 0);
      }
      return workspaceGate().run(stamp, () =>
        vaultActivity.run("library", () => fn(event, ...args)),
      );
    });
  };
  handleSweep(
    IPC_CHANNELS.sweepBegin,
    async (event): Promise<unknown> => {
      if (!librarySweepEnabled()) return { ok: false, reason: "flag-off" };
      return sweep.begin({ windowId: event.sender?.id ?? null });
    },
    true,
  );
  handleSweep(
    IPC_CHANNELS.sweepApply,
    async (event, decisions: unknown): Promise<unknown> => {
      if (!librarySweepEnabled()) throw new Error("sweep: disabled");
      const sender = event.sender;
      const generation = sweepArrivalGenerations.get(event) ?? 0;
      const result = await sweep.apply(decisions, {
        windowId: sender?.id ?? null,
        isSenderAlive: () => sweepSenderAlive(sender, generation),
      });
      if (result.applied.length > 0 || result.failed.length > 0) broadcastLibraryChanged();
      return result;
    },
    true,
  );
  handleSweep(IPC_CHANNELS.sweepUndo, async (_event, batchId: unknown): Promise<unknown> => {
    const result = await sweep.undo(batchId);
    if (result.ok) broadcastLibraryChanged();
    return result;
  });
  handleSweep(IPC_CHANNELS.sweepFinalize, async (_event, batchId: unknown): Promise<unknown> => {
    const result = await sweep.finalize(batchId);
    if (result.ok && result.purged.length > 0) broadcastLibraryChanged();
    return result;
  });
  handleSweep(
    IPC_CHANNELS.sweepHashCandidates,
    async (_event, request: unknown): Promise<unknown> => {
      if (!librarySweepEnabled()) return { ok: false, reason: "flag-off" };
      return sweep.hashCandidates(request);
    },
  );
  ipcMain.handle(IPC_CHANNELS.sweepCancelHashes, (_event, sessionId: unknown): void => {
    if (typeof sessionId === "string" && sessionId.length > 0) sweep.cancelHashes(sessionId);
  });
  handleVault(IPC_CHANNELS.trashList, async () => (await trashForActive()).list());
  handleVault(IPC_CHANNELS.trashItems, async (items: unknown, kind: unknown): Promise<unknown> => {
    if (!Array.isArray(items)) throw new Error("trash: items must be an array");
    if (kind !== undefined && kind !== "trash" && kind !== "immediate-delete") {
      throw new Error("trash: invalid kind");
    }
    const refs: TrashItemRef[] = [];
    for (const raw of items) {
      if (!raw || typeof raw !== "object") throw new Error("trash: invalid item");
      const record = raw as Record<string, unknown>;
      const id = record["id"];
      const assetId = record["assetId"];
      const workspaceId = record["workspaceId"];
      if (typeof id !== "string" || typeof assetId !== "string") {
        throw new Error("trash: invalid item");
      }
      refs.push({
        id,
        assetId,
        ...(typeof workspaceId === "string" ? { workspaceId } : {}),
      });
    }
    const trash = await trashForActive();
    const outcomes = await trash.trashItems(refs, (kind ?? "trash") as TrashKind);
    if (outcomes.some((outcome) => outcome.ok || outcome.reason === "failed")) {
      broadcastLibraryChanged();
    }
    await syncTrashCloudRetry(trash);
    return outcomes;
  });
  handleVault(IPC_CHANNELS.trashRestore, async (entryIds: unknown): Promise<unknown> => {
    if (!Array.isArray(entryIds)) throw new Error("trash: entry ids must be an array");
    for (const entryId of entryIds) {
      if (!isTrashEntryId(entryId)) throw new Error("trash: invalid entry id");
    }
    const outcomes = await (await trashForActive()).restoreEntries(entryIds as string[]);
    if (outcomes.some((outcome) => outcome.ok || outcome.reason === "failed")) {
      broadcastLibraryChanged();
    }
    return outcomes;
  });
  handleVault(IPC_CHANNELS.trashDelete, async (entryId: unknown): Promise<unknown> => {
    if (!isTrashEntryId(entryId)) throw new Error("trash: invalid entry id");
    const trash = await trashForActive();
    try {
      const result = await trash.deleteEntry(entryId);
      if (result.ok) broadcastLibraryChanged();
      return result;
    } catch (error) {
      broadcastLibraryChanged();
      throw error;
    } finally {
      await syncTrashCloudRetry(trash);
    }
  });
  handleVault(IPC_CHANNELS.trashEmpty, async (): Promise<unknown> => {
    const trash = await trashForActive();
    try {
      const result = await trash.empty();
      if (result.deleted > 0) broadcastLibraryChanged();
      return result;
    } catch (error) {
      broadcastLibraryChanged();
      throw error;
    } finally {
      await syncTrashCloudRetry(trash);
    }
  });
  // Tags (features/library-tags). Every change re-lists the Library in every window, so cards,
  // filters and the drawer never disagree about a tag's name or color.
  let deviceId = "unknown";
  void trashDeviceId(app.getPath("userData")).then((id) => (deviceId = id));
  const tags: TagRepository = new VaultTagRepository(currentVault, () => deviceId);
  // A brand-new tag carries no item yet, so its summary needs no counting scan of the vault.
  const fresh = (tag: Omit<TagSummary, "count">): TagSummary => ({
    id: tag.id,
    name: tag.name,
    slug: tag.slug,
    color: tag.color,
    count: 0,
  });
  const changed = async <T>(work: Promise<T>): Promise<T> => {
    const result = await work;
    broadcastLibraryChanged();
    return result;
  };
  // The tag registry is read and then written with awaits between: the gate keeps a switch
  // out of that window, so a write never lands in another workspace's tags.json.
  handleVault(IPC_CHANNELS.listTags, () => tags.list());
  handleVault(IPC_CHANNELS.createTag, async (name: unknown, color: unknown) =>
    fresh(await changed(tags.create(String(name), isTagColor(color) ? color : undefined))),
  );
  // Rename and recolor answer nothing: the broadcast re-lists every window's tags.
  handleVault(IPC_CHANNELS.renameTag, async (id: unknown, name: unknown) => {
    await changed(tags.rename(String(id), String(name)));
  });
  handleVault(IPC_CHANNELS.recolorTag, async (id: unknown, color: unknown) => {
    if (!isTagColor(color)) throw new Error("tags: not a palette color");
    await changed(tags.recolor(String(id), color));
  });
  handleVault(IPC_CHANNELS.deleteTag, (id: unknown) => changed(tags.remove(String(id))));
  handleVault(IPC_CHANNELS.setItemTags, (itemId: unknown, tagIds: unknown) =>
    changed(
      tags.assign(
        String(itemId),
        Array.isArray(tagIds) ? tagIds.filter((t): t is string => typeof t === "string") : [],
      ),
    ),
  );
  handleVault(IPC_CHANNELS.backfillLocalRecordingMeta, (id: string, meta: RecordingBackfillMeta) =>
    currentVault().backfill(id, meta),
  );
  // NIW2-845: the Library composites the webcam bubble into the poster; main validates the
  // bytes as a JPEG and writes them with the marker. A non-webcam item is refused (null).
  handleVault(IPC_CHANNELS.writeWebcamThumbnail, (id: string, assetId: unknown, jpeg: unknown) => {
    if (typeof assetId !== "string" || !assetId) throw new Error("webcam thumbnail: no asset id");
    const bytes = jpeg instanceof ArrayBuffer ? Buffer.from(jpeg) : null;
    if (!bytes || !isJpeg(bytes)) throw new Error("webcam thumbnail: not a JPEG");
    return currentVault().writeWebcamThumbnail(id, assetId, bytes);
  });
  // remove() deletes every companion, the edit session and its assets included.
  handleVault(IPC_CHANNELS.deleteLocalRecording, (id: string) =>
    withItemLock(activeWorkspace().id, id, () => currentVault().remove(id)),
  );
  ipcMain.handle(
    IPC_CHANNELS.revealLocalRecording,
    scoped(async (id: string) => shell.showItemInFolder(await currentVault().filePath(id))),
  );
  // NIW2-669: open a local recording in its default app, and give the renderer its path. Both
  // resolve the id inside the vault (the renderer never names a path) and go through
  // handleVault, so maintenance mode refuses them: openPath launches the file itself.
  handleVault(IPC_CHANNELS.openLocalRecording, async (id: string) => {
    const file = await localRecordingFile(id);
    if (!file) throw new Error("open: no local recording for this id");
    // An evicted file opens by downloading it; Kaipu never starts that itself
    // (features/synced-workspaces).
    await currentVault().assertLocal([file]);
    const error = await shell.openPath(file);
    if (error) throw new Error(error);
  });
  // Shared library (AC3): "Download" reads an evicted item's file in a killable child. The renderer
  // names an item id; the file is resolved inside the active vault. A read never outlives the
  // workspace it started in, or the app.
  const downloads = new EvictedDownloadService({
    synced: () => activeEvictionProbe() !== null,
    resolveFile: (id) => resolveDownloadFile(currentVault(), vaultPath(), id),
    isEvicted: (file) => evictions.isEvicted(file),
    invalidate: (file) => evictions.invalidate(file),
    spawn: spawnReader,
    sizes: readSizes,
    publish: (event) => broadcast(IPC_CHANNELS.libraryDownloadProgress, event),
    changed: broadcastLibraryChanged,
  });
  onActiveWorkspaceCommitted(() => downloads.killAll({ notify: true }));
  app.on("before-quit", () => downloads.killAll());
  handleVault(IPC_CHANNELS.libraryDownloadStart, (id: unknown) => {
    if (typeof id !== "string") throw new Error("download: invalid id");
    return downloads.start(id);
  });
  handleVault(IPC_CHANNELS.libraryDownloadCancel, (id: unknown) => {
    if (typeof id !== "string") throw new Error("download: invalid id");
    return downloads.cancel(id);
  });
  handleVault(IPC_CHANNELS.libraryDownloadStatus, (id: unknown) => {
    if (typeof id !== "string") throw new Error("download: invalid id");
    return downloads.status(id);
  });
  handleVault(IPC_CHANNELS.localRecordingPath, (id: string) => localRecordingFile(id));
  // NIW2-217: GIF export. Bytes are validated (GIF89a, ≤ 64 MB) and the path is chosen here.
  handleVault(IPC_CHANNELS.gifSave, async (bytes: ArrayBuffer, meta: GifSaveMeta) => {
    const recording = await saveGif({ vaultDir: vaultPath, vault: currentVault }, bytes, meta);
    broadcastLibraryChanged();
    return recording;
  });
  // NIW2-217: drag a vault file out (e.g. a GIF into Slack or a GitHub comment). The id is
  // resolved inside the vault — the renderer never names a path.
  // NIW2-218: when the renderer sends the item's title, the dragged file carries it instead of
  // the vault id. The vault keeps its id name; the friendly file is a hard link (no extra
  // space) in `<vault>/.kaipu/drag/` (same volume), pruned when older than an hour and wiped
  // on quit. A synced workspace gets a real copy in its scratch folder instead (decision 15).
  ipcMain.on(IPC_CHANNELS.startFileDrag, (event, stamp: unknown, id: string, name?: unknown) => {
    void workspaceGate()
      .run(stamp, async () => {
        if (typeof id !== "string" || /[\\/]|\.\./.test(id)) return;
        const vault = currentVault();
        const file = await vault.filePath(id);
        // A synced workspace (decision 15): an evicted file cannot be dragged (a copy would
        // download it), and the drag copy is a real copy in userData, never a hard link.
        const scratch = activeScratch();
        const probe = activeEvictionProbe();
        const poster = vault.thumbnailPath(id);
        // An offloaded poster is never read for the icon (reading it downloads it): the drag
        // gets a placeholder icon instead, and still works, because the media is local.
        let posterOffloaded = false;
        if (probe) {
          const offloaded = await probe([file, poster]);
          if (offloaded.has(file)) return;
          posterOffloaded = offloaded.has(poster);
        }
        // macOS refuses a drag without an icon; the poster is there for videos and GIFs.
        const icon = posterOffloaded
          ? nativeImage.createFromBuffer(DRAG_PLACEHOLDER_ICON_PNG)
          : nativeImage.createFromPath(poster);
        if (icon.isEmpty()) return;
        const root = scratch
          ? scratchDrag(app.getPath("userData"), activeWorkspace().id)
          : dragRoot(vault.directory);
        // A synced workspace always drags a copy, named or not: the original never leaves it.
        const copyName =
          typeof name === "string" && name.length > 0
            ? friendlyDragName(name, extname(file))
            : scratch !== null
              ? basename(file)
              : null;
        const dragFile =
          copyName !== null
            ? await createDragCopy(vault.directory, file, copyName, undefined, {
                root,
                synced: scratch !== null,
              })
            : file;
        // A move of this item waits 10 s after a drag, and removes its drag folder
        // (features/moving-items-between-workspaces).
        const workspaceId = activeWorkspace().id;
        const inDragRoot = dragFile.startsWith(root);
        dragLedger.record({ workspaceId, itemId: id, dir: inDragRoot ? dirname(dragFile) : null });
        event.sender.startDrag({ file: dragFile, icon: icon.resize({ width: 96 }) });
      })
      .catch((error) => console.error("file drag failed", error));
  });

  // NIW2-579: bring outside videos into the vault. Main validates and copies; the renderer
  // only ever names paths (from the dialog here, or from a drop), never writes. Each import
  // runs inside the workspace gate and under one vault lease, like every other vault write.
  const importDeps: ImportVideoDeps = {
    vaultDir: vaultPath,
    vault: currentVault,
    newId: (now) => importedId(now),
  };
  const importAndBroadcast = async (stamp: unknown, paths: unknown): Promise<ImportVideoResult> =>
    workspaceGate().run(stamp, () =>
      vaultActivity.run("library", async () => {
        const result = await importVideoFiles(paths, importDeps);
        if (result.imported.length > 0) broadcastLibraryChanged();
        return result;
      }),
    );
  ipcMain.handle(
    IPC_CHANNELS.importVideos,
    async (event, stamp: unknown): Promise<ImportVideoResult> => {
      // Refused before the dialog while "Check and fix files" runs, rather than after the
      // user picked files.
      if (vaultActivity.inMaintenance) throw new MaintenanceError();
      const window = BrowserWindow.fromWebContents(event.sender);
      const t = createMainTranslator(getAppSettings().locale);
      const options: Electron.OpenDialogOptions = {
        title: t("dialogs.importVideoTitle"),
        buttonLabel: t("dialogs.importVideoButton"),
        properties: ["openFile", "multiSelections"],
        filters: [
          {
            name: t("dialogs.importVideoFileType"),
            extensions: IMPORTABLE_VIDEO_EXTENSIONS.map((ext) => ext.slice(1)),
          },
        ],
      };
      // The dialog stays outside the gate: a workspace switch must not wait on the user.
      const picked = window
        ? await dialog.showOpenDialog(window, options)
        : await dialog.showOpenDialog(options);
      if (picked.canceled || picked.filePaths.length === 0) {
        return { imported: [], failed: [], canceled: true };
      }
      return importAndBroadcast(stamp, picked.filePaths);
    },
  );
  ipcMain.handle(IPC_CHANNELS.importVideoFiles, (_event, stamp: unknown, paths: unknown) =>
    importAndBroadcast(stamp, paths),
  );

  // Video-editor session persistence (save on export, load on editor mount).
  registerVideoEditSessionHandlers(currentVault);
  return {
    refreshCatalog: (force?: boolean) => service.refreshCatalog(force ? { force: true } : {}),
    waitForSweepApply: () => sweep.waitForApply(),
    hasPendingSweepApply: () => sweep.hasPendingApply(),
  };
}

export function initializeVaultTrash(): Promise<void> {
  if (!trashInitPromise) {
    trashInitPromise = (async () => {
      trashInitialized = true;
      if (!trashListenerInstalled) {
        trashListenerInstalled = true;
        onActiveWorkspaceCommitted(() => {
          if (!trashInitialized) return;
          void beginTrashRecovery();
        });
      }
      await beginTrashRecovery();
      // The 30-day purge runs in the background; startup waits only for recovery.
      void sweepAgedTrash();
      const timer = setInterval(() => {
        if (appShutdown.isQuitting()) return;
        void sweepAgedTrash();
      }, TRASH_PURGE_INTERVAL_MS);
      timer.unref?.();
      appShutdown.register({
        name: "vault trash purge timer",
        dispose: () => {
          clearInterval(timer);
          if (cloudRetryTimer) {
            clearTimeout(cloudRetryTimer);
            cloudRetryTimer = null;
          }
        },
      });
    })();
  }
  return trashInitPromise;
}

/** An imported item's id: `imported-2026-10-31-13-51-00`, the stamp of when it came in. */
function importedId(now: number): string {
  const iso = new Date(now).toISOString().replace(/[:.]/g, "-").replace("T", "-").slice(0, 19);
  return `imported-${iso}`;
}
