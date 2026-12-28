import { randomUUID } from "node:crypto";
import { lstat, mkdir, readdir, rename, rm, stat, utimes } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import {
  TRASH_RETENTION_MS,
  isTrashEntryId,
  type TrashDeleteResult,
  type TrashEmptyResult,
  type TrashEntry,
  type TrashItemOutcome,
  type TrashItemRef,
  type TrashKind,
  type TrashRestoreOutcome,
  type TrashSkipReason,
} from "@shared/types/library-trash";
import { withLock } from "./atomic-write";
import { EvictedFileError } from "./dataless";
import { withItemLock } from "./item-lock";
import { isPlainItemId, LibraryVault, MEDIA_EXTS, META_DIR, NAMES_LOCK } from "./library-vault";
import { placeByRename, placeNoReplace, takenError } from "./safe-place";

/**
 * Kaipu's own Trash (features/library-trash): `.kaipu/trash/<trashEntryId>/` inside the
 * workspace folder. Every file moves by `rename` (same volume, mtime kept, never a copy fallback
 * across devices). A crash at any point leaves the item either live or in one entry; `recover()`
 * at start finishes or rolls back entries of this Mac, `purgeExpired()` deletes 30-day-old trash
 * and leftover immediate deletes, and a manifest that does not parse is never deleted.
 *
 * Pure Node (no Electron): the directory, device id, clock and skip predicates are injected.
 */

export type TrashManifestState = "moving" | "trashed" | "restoring";

export interface TrashManifest {
  version: 1;
  state: TrashManifestState;
  kind: TrashKind;
  deviceId: string;
  assetId: string;
  /** Original vault stem. */
  originalId: string;
  /** Vault-relative paths (POSIX separators) of the media, companions and assets folder. */
  originalPaths: string[];
  trashedAt: number;
  /** Total bytes of the media and companions moved. */
  bytes: number;
  title: string;
  mediaKind: TrashEntry["mediaKind"];
  /** Set before a restore moves files back; recovery uses it to finish or roll back. */
  restoreId?: string;
}

export type TrashStep =
  | "manifest-moving"
  | "media-moved"
  | "companion-moved"
  | "manifest-trashed"
  | "manifest-restoring"
  | "restore-file-moved"
  | "restore-media-moved"
  | "entry-removed";

export interface TrashHooks {
  after?(step: TrashStep, detail?: { path?: string }): void | Promise<void>;
}

/** Thrown by a test hook to stop at a crash point; no cleanup runs after it. */
export class SimulatedCrash extends Error {
  constructor(readonly step: TrashStep) {
    super(`simulated crash after ${step}`);
    this.name = "SimulatedCrash";
  }
}

export interface TrashDeps {
  /** Item-lock namespace; defaults to the vault's workspace id (or its directory). */
  workspaceId?: string;
  deviceId: string;
  now?: () => number;
  hooks?: TrashHooks;
  isExporting?: () => boolean;
  isRecording?: () => boolean;
  isOpenInEditor?: (id: string, assetId: string) => boolean;
  draggedJustNow?: (id: string) => boolean;
}

const LOCKED_CODES = new Set(["EPERM", "EBUSY", "EACCES", "ETXTBSY"]);
const RENAME_DELAYS_MS = [150, 400, 900];
const sleepFor = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | null)?.code;
}

const skip = (id: string, assetId: string, reason: TrashSkipReason): TrashItemOutcome => ({
  id,
  assetId,
  ok: false,
  reason,
});

/** Whether the workspace has a Trash folder yet (the purge and list fast path). */
export async function trashDirectoryExists(directory: string): Promise<boolean> {
  try {
    const info = await lstat(join(directory, META_DIR, "trash"));
    return info.isDirectory() && !info.isSymbolicLink();
  } catch {
    return false;
  }
}

function isSafeRelative(rel: string): boolean {
  if (!rel || isAbsolute(rel) || rel.includes("\\") || rel.includes("\0")) return false;
  return rel.split("/").every((part) => part !== "" && part !== "." && part !== "..");
}

function relativeInVault(directory: string, absolute: string): string {
  const rel = relative(directory, absolute).split(sep).join("/");
  if (!isSafeRelative(rel)) throw new Error(`path outside the vault: "${absolute}"`);
  return rel;
}

function vaultPath(directory: string, rel: string): string {
  return join(directory, ...rel.split("/"));
}

function mediaPathOf(manifest: Pick<TrashManifest, "originalPaths">): string | null {
  const media = manifest.originalPaths.filter((rel) => !rel.startsWith(".kaipu/"));
  return media.length === 1 ? (media[0] ?? null) : null;
}

/** Where a path of `originalId` lives after a restore under `newId`. */
function mapPathForId(rel: string, originalId: string, newId: string): string {
  if (rel.startsWith(".kaipu/")) {
    const rest = rel.slice(".kaipu/".length);
    if (!rest.startsWith(originalId)) throw new Error(`unexpected companion path "${rel}"`);
    return `.kaipu/${newId}${rest.slice(originalId.length)}`;
  }
  if (!rel.startsWith(originalId)) throw new Error(`unexpected media path "${rel}"`);
  return `${newId}${rel.slice(originalId.length)}`;
}

function parseManifest(value: unknown): TrashManifest | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  if (v.version !== 1) return null;
  const state = v.state;
  if (state !== "moving" && state !== "trashed" && state !== "restoring") return null;
  const kind = v.kind;
  if (kind !== "trash" && kind !== "immediate-delete") return null;
  if (typeof v.deviceId !== "string" || v.deviceId.length === 0) return null;
  if (typeof v.assetId !== "string" || v.assetId.length === 0) return null;
  if (typeof v.originalId !== "string" || !isPlainItemId(v.originalId)) return null;
  const originalId = v.originalId;
  if (!Array.isArray(v.originalPaths) || v.originalPaths.length === 0) return null;
  if (
    !v.originalPaths.every((rel): rel is string => typeof rel === "string" && isSafeRelative(rel))
  )
    return null;
  const originalPaths = v.originalPaths as string[];
  if (new Set(originalPaths).size !== originalPaths.length) return null;
  const mediaPaths = originalPaths.filter((rel) => !rel.startsWith(".kaipu/"));
  if (mediaPaths.length !== 1) return null;
  const mediaRel = mediaPaths[0]!;
  if (!MEDIA_EXTS.some((ext) => mediaRel === `${originalId}${ext}`)) return null;
  for (const rel of originalPaths) {
    if (rel === mediaRel) continue;
    if (!rel.startsWith(`.kaipu/${originalId}`)) return null;
  }
  if (typeof v.trashedAt !== "number" || !Number.isFinite(v.trashedAt) || v.trashedAt < 0)
    return null;
  if (typeof v.bytes !== "number" || !Number.isFinite(v.bytes) || v.bytes < 0) return null;
  if (typeof v.title !== "string") return null;
  const mediaKind = v.mediaKind;
  if (mediaKind !== "recording" && mediaKind !== "screenshot" && mediaKind !== "gif") return null;
  const restoreId = v.restoreId;
  if (restoreId !== undefined && (typeof restoreId !== "string" || !isPlainItemId(restoreId))) {
    return null;
  }
  if (state === "restoring" && typeof restoreId !== "string") return null;
  return {
    version: 1,
    state,
    kind,
    deviceId: v.deviceId,
    assetId: v.assetId,
    originalId,
    originalPaths,
    trashedAt: v.trashedAt,
    bytes: v.bytes,
    title: v.title,
    mediaKind,
    ...(typeof restoreId === "string" ? { restoreId } : {}),
  };
}

type ManifestRead =
  | { status: "ok"; manifest: TrashManifest; raw: Record<string, unknown> }
  | { status: "missing" | "unreadable" | "invalid" | "evicted" };

async function lstatOrNull(path: string) {
  try {
    return await lstat(path);
  } catch (error) {
    if (errorCode(error) === "ENOENT" || errorCode(error) === "ENOTDIR") return null;
    throw error;
  }
}

async function measurePath(path: string): Promise<number> {
  const info = await lstat(path);
  if (info.isDirectory()) {
    let total = 0;
    for (const name of await readdir(path)) total += await measurePath(join(path, name));
    return total;
  }
  return info.isFile() ? info.size : 0;
}

async function filesInTree(path: string): Promise<string[]> {
  const info = await lstatOrNull(path);
  if (!info) return [];
  if (!info.isDirectory()) return [path];
  const found: string[] = [];
  for (const name of await readdir(path)) found.push(...(await filesInTree(join(path, name))));
  return found;
}

/**
 * Whether `abs` is a regular file, not a symlink, with no symlink in any path component below
 * `root`. Never follows a link and never creates anything.
 */
async function isRegularFileNoSymlink(root: string, abs: string): Promise<boolean> {
  const rel = relative(root, abs);
  if (!rel || rel === "." || rel.startsWith("..") || isAbsolute(rel)) return false;
  const parts = rel.split(sep);
  let current = root;
  for (let index = 0; index < parts.length; index += 1) {
    current = join(current, parts[index]!);
    let info;
    try {
      info = await lstat(current);
    } catch {
      return false;
    }
    if (info.isSymbolicLink()) return false;
    const last = index === parts.length - 1;
    if (last) return info.isFile();
    if (!info.isDirectory()) return false;
  }
  return false;
}

export class VaultTrash {
  constructor(
    private readonly vault: LibraryVault,
    private readonly deps: TrashDeps,
  ) {}

  private get directory(): string {
    return this.vault.directory;
  }

  private get workspaceId(): string {
    return this.deps.workspaceId ?? this.vault.workspaceId ?? this.directory;
  }

  private get trashDir(): string {
    return join(this.directory, META_DIR, "trash");
  }

  private entryDir(entryId: string): string {
    return join(this.trashDir, entryId);
  }

  private manifestPath(entryId: string): string {
    return join(this.entryDir(entryId), "manifest.json");
  }

  private entryPath(entryId: string, rel: string): string {
    return vaultPath(this.entryDir(entryId), rel);
  }

  private entryLock(entryId: string): string {
    return `trash:${this.directory}:${entryId}`;
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  private async after(step: TrashStep, detail?: { path?: string }): Promise<void> {
    await this.deps.hooks?.after?.(step, detail);
  }

  private async entryIds(): Promise<string[]> {
    let entries;
    try {
      entries = await readdir(this.trashDir, { withFileTypes: true });
    } catch (error) {
      const code = errorCode(error);
      if (code === "ENOENT" || code === "ENOTDIR") return [];
      throw error;
    }
    return entries
      .filter(
        (entry) => entry.isDirectory() && !entry.isSymbolicLink() && isTrashEntryId(entry.name),
      )
      .map((entry) => entry.name);
  }

  private async readManifest(entryId: string): Promise<ManifestRead> {
    if (!isTrashEntryId(entryId)) return { status: "invalid" };
    const trashInfo = await lstatOrNull(this.trashDir);
    if (!trashInfo) return { status: "missing" };
    if (!trashInfo.isDirectory() || trashInfo.isSymbolicLink()) return { status: "invalid" };
    const dirInfo = await lstatOrNull(this.entryDir(entryId));
    if (!dirInfo) return { status: "missing" };
    if (!dirInfo.isDirectory() || dirInfo.isSymbolicLink()) return { status: "invalid" };
    const path = this.manifestPath(entryId);
    const info = await lstatOrNull(path);
    if (!info) return { status: "missing" };
    if (!info.isFile() || info.isSymbolicLink()) return { status: "invalid" };
    let rawText: string;
    try {
      rawText = await this.vault.readTextBounded(path);
    } catch (error) {
      if (errorCode(error) === "ENOENT") return { status: "missing" };
      if (error instanceof EvictedFileError) return { status: "evicted" };
      return { status: "unreadable" };
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      return { status: "invalid" };
    }
    const manifest = parseManifest(parsed);
    if (!manifest) return { status: "invalid" };
    return {
      status: "ok",
      manifest,
      raw: parsed as Record<string, unknown>,
    };
  }

  private async writeManifest(
    entryId: string,
    manifest: TrashManifest,
    raw?: Record<string, unknown>,
  ): Promise<void> {
    const dir = this.entryDir(entryId);
    await mkdir(dir, { recursive: true });
    const data: Record<string, unknown> = { ...raw, ...manifest };
    if (manifest.restoreId === undefined) delete data["restoreId"];
    await this.vault.writeAtomic(this.manifestPath(entryId), JSON.stringify(data, null, 2));
  }

  private async resolveAssetId(assetId: string): Promise<string | null> {
    try {
      return await this.vault.resolveAssetId(assetId);
    } catch {
      return null;
    }
  }

  private async assetIsLive(assetId: string): Promise<boolean> {
    try {
      return (await this.vault.resolveAssetId(assetId)) !== null;
    } catch {
      // Two local items claim it (ambiguous) or its record cannot be read: never restore on top.
      return true;
    }
  }

  /** Move `from` to `to` by rename only; `EXDEV` is an error, never a copy. */
  private async renameMove(from: string, to: string): Promise<void> {
    await mkdir(dirname(to), { recursive: true });
    const [sourceInfo, parentInfo] = await Promise.all([stat(from), stat(dirname(to))]);
    if (sourceInfo.dev !== parentInfo.dev) {
      throw Object.assign(new Error(`"${from}" is on another device than "${to}"`), {
        code: "EXDEV",
        path: from,
      });
    }
    const existing = await lstatOrNull(to);
    if (existing) throw takenError(to);
    let lastError: unknown;
    for (let attempt = 0; attempt <= RENAME_DELAYS_MS.length; attempt += 1) {
      try {
        await rename(from, to);
        return;
      } catch (error) {
        lastError = error;
        const code = errorCode(error);
        if (!code || !LOCKED_CODES.has(code) || attempt === RENAME_DELAYS_MS.length) break;
        await sleepFor(RENAME_DELAYS_MS[attempt]!);
      }
    }
    throw lastError;
  }

  /**
   * Put a file or folder back in the vault without ever replacing something there, and without
   * a copy across devices. Plain files use `placeNoReplace`; synced folders `placeByRename`;
   * directories a guarded plain rename (`placeNoReplace` only handles files).
   */
  private async placeBack(from: string, to: string): Promise<void> {
    const info = await lstat(from);
    if (info.isDirectory()) {
      await this.renameMove(from, to);
      return;
    }
    const [sourceInfo, parentInfo] = await Promise.all([stat(from), stat(dirname(to))]);
    if (sourceInfo.dev !== parentInfo.dev) {
      throw Object.assign(new Error(`"${from}" is on another device than "${to}"`), {
        code: "EXDEV",
        path: from,
      });
    }
    const placed = this.vault.synced
      ? await placeByRename(from, to, { intoSynced: true })
      : await placeNoReplace(from, to, { stuck: "rollback" });
    if (placed === "taken") throw takenError(to);
    // A same-volume filesystem without hard links (exFAT) copies; keep the original mtime.
    await utimes(to, info.atime, info.mtime).catch(() => {});
  }

  /** Files to probe for eviction before trashing or restoring (media, companions, assets files). */
  private async probePathsFor(entryId: string | null, rels: string[]): Promise<string[]> {
    const base = entryId === null ? this.directory : this.entryDir(entryId);
    const paths: string[] = [];
    for (const rel of rels) {
      const abs = vaultPath(base, rel);
      const info = await lstatOrNull(abs);
      if (!info) continue;
      if (info.isDirectory()) paths.push(...(await filesInTree(abs)));
      else paths.push(abs);
    }
    return paths;
  }

  private async usedByProject(
    ownId: string,
    assetId: string,
  ): Promise<"none" | "used" | "evicted"> {
    const metaDir = join(this.directory, META_DIR);
    let names: string[];
    try {
      names = await readdir(metaDir);
    } catch (error) {
      if (errorCode(error) === "ENOENT") return "none";
      throw error;
    }
    const own = this.vault.companionPaths(ownId).editSession;
    for (const name of names) {
      if (!name.endsWith(".edit.json")) continue;
      const path = join(metaDir, name);
      if (path === own) continue;
      let raw: string;
      try {
        raw = await this.vault.readTextBounded(path);
      } catch (error) {
        if (errorCode(error) === "ENOENT") continue;
        if (error instanceof EvictedFileError) return "evicted";
        // Cannot prove it does not reference the item: safest is to leave the item alone.
        return "used";
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        continue;
      }
      const scene =
        parsed && typeof parsed === "object" && !Array.isArray(parsed)
          ? (parsed as Record<string, unknown>)["scene"]
          : null;
      const sources =
        scene && typeof scene === "object" && !Array.isArray(scene)
          ? (scene as Record<string, unknown>)["sources"]
          : null;
      if (
        Array.isArray(sources) &&
        sources.some(
          (source) =>
            source &&
            typeof source === "object" &&
            (source as Record<string, unknown>)["assetId"] === assetId,
        )
      ) {
        return "used";
      }
    }
    return "none";
  }

  private async sourcePathsFor(
    id: string,
    mediaPath: string,
  ): Promise<{ paths: { rel: string; abs: string }[]; bytes: number }> {
    const mediaRel = relativeInVault(this.directory, mediaPath);
    const info = await lstatOrNull(mediaPath);
    if (!info || !info.isFile()) throw new Error(`no media file for "${id}"`);
    const paths: { rel: string; abs: string }[] = [{ rel: mediaRel, abs: mediaPath }];
    let bytes = info.size;
    const companions = this.vault.companionPaths(id);
    for (const abs of Object.values(companions)) {
      const companionInfo = await lstatOrNull(abs);
      if (!companionInfo) continue;
      paths.push({ rel: relativeInVault(this.directory, abs), abs });
      bytes += await measurePath(abs);
    }
    return { paths, bytes };
  }

  private async trashOne(ref: TrashItemRef, kind: TrashKind): Promise<TrashItemOutcome> {
    if (
      ref.workspaceId !== undefined &&
      this.vault.workspaceId !== null &&
      ref.workspaceId !== this.vault.workspaceId
    ) {
      return skip(ref.id, ref.assetId, "foreign-workspace");
    }
    if (typeof ref.id !== "string" || typeof ref.assetId !== "string" || !isPlainItemId(ref.id)) {
      return skip(ref.id ?? "", ref.assetId ?? "", "not-found");
    }
    let id = await this.resolveAssetId(ref.assetId);
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (id === null) return skip(ref.id, ref.assetId, "not-found");
      const currentId = id;
      const locked = await withItemLock(this.workspaceId, currentId, () =>
        withLock(
          NAMES_LOCK,
          async (): Promise<{ outcome: TrashItemOutcome } | { renamedTo: string }> => {
            const liveId = await this.resolveAssetId(ref.assetId);
            if (liveId === null) {
              return { outcome: skip(currentId, ref.assetId, "not-found") };
            }
            if (liveId !== currentId) return { renamedTo: liveId };
            return { outcome: await this.trashLocked(currentId, ref.assetId, kind) };
          },
        ),
      );
      if ("renamedTo" in locked) {
        // Renamed between resolving the asset and taking the locks: release and retry once.
        id = locked.renamedTo;
        continue;
      }
      return locked.outcome;
    }
    return skip(id ?? ref.id, ref.assetId, "not-found");
  }

  private async trashLocked(
    id: string,
    assetId: string,
    kind: TrashKind,
  ): Promise<TrashItemOutcome> {
    const item = await this.vault.describe(id);
    if (!item || item.metadataIssue || item.assetId !== assetId) {
      return skip(id, assetId, "not-found");
    }
    if (this.deps.isOpenInEditor?.(id, assetId)) return skip(id, assetId, "open-in-editor");
    if (this.deps.isExporting?.()) return skip(id, assetId, "exporting");
    if (this.deps.isRecording?.()) return skip(id, assetId, "recording");
    if (this.deps.draggedJustNow?.(id)) return skip(id, assetId, "dragging");
    if ((await this.vault.sharesCompanionsWith(id)) !== null) {
      return skip(id, assetId, "shared-companions");
    }
    const project = await this.usedByProject(id, assetId);
    if (project === "evicted") return skip(id, assetId, "evicted");
    if (project === "used") return skip(id, assetId, "used-by-project");

    const source = await this.sourcePathsFor(id, item.filePath);
    if (this.vault.synced) {
      const probes = await this.probePathsFor(
        null,
        source.paths.map((entry) => entry.rel),
      );
      if ((await this.vault.evictedAmong(probes)).size > 0) {
        return skip(id, assetId, "evicted");
      }
    }

    const entryId = randomUUID();
    const manifest: TrashManifest = {
      version: 1,
      state: "moving",
      kind,
      deviceId: this.deps.deviceId,
      assetId,
      originalId: id,
      originalPaths: source.paths.map((entry) => entry.rel),
      trashedAt: this.now(),
      bytes: source.bytes,
      title: item.title,
      mediaKind: item.kind,
    };
    const existingTrash = await lstatOrNull(this.trashDir);
    if (existingTrash && (!existingTrash.isDirectory() || existingTrash.isSymbolicLink())) {
      throw new Error(`the Trash path is not a directory: ${this.trashDir}`);
    }
    await mkdir(this.trashDir, { recursive: true });
    const trashInfo = await lstat(this.trashDir);
    if (!trashInfo.isDirectory() || trashInfo.isSymbolicLink()) {
      throw new Error(`the Trash path is not a directory: ${this.trashDir}`);
    }
    const entryDir = this.entryDir(entryId);
    await mkdir(entryDir);
    const vaultDev = (await stat(this.directory)).dev;
    const trashDev = (await stat(entryDir)).dev;
    if (vaultDev !== trashDev) {
      await rm(entryDir, { recursive: true, force: true }).catch(() => {});
      throw Object.assign(new Error(`the Trash folder is on another device than the vault`), {
        code: "EXDEV",
      });
    }

    const mediaRel = source.paths[0]!.rel;
    let mediaMoved = false;
    try {
      await this.writeManifest(entryId, manifest);
      await this.after("manifest-moving");
      await this.renameMove(item.filePath, this.entryPath(entryId, mediaRel));
      mediaMoved = true;
      await this.after("media-moved", { path: mediaRel });
      for (const entry of source.paths.slice(1)) {
        await this.renameMove(entry.abs, this.entryPath(entryId, entry.rel));
        await this.after("companion-moved", { path: entry.rel });
      }
      const trashed: TrashManifest = { ...manifest, state: "trashed" };
      await this.writeManifest(entryId, trashed);
      await this.after("manifest-trashed");
      if (kind === "immediate-delete") {
        await rm(entryDir, { recursive: true, force: true });
        await this.after("entry-removed");
      }
      return { id, assetId, ok: true, entryId };
    } catch (error) {
      if (error instanceof SimulatedCrash) throw error;
      if (!mediaMoved) {
        await rm(entryDir, { recursive: true, force: true }).catch(() => {});
        throw error;
      }
      // Past the media move: try to finish now so the item is not stranded until next start.
      try {
        await this.finishMoving(entryId, manifest);
        if (kind === "immediate-delete") {
          await rm(entryDir, { recursive: true, force: true });
        }
        return { id, assetId, ok: true, entryId };
      } catch {
        // Leave the manifest in `moving`; recovery finishes it at the next start.
        throw error;
      }
    }
  }

  private async finishMoving(
    entryId: string,
    manifest: TrashManifest,
    raw?: Record<string, unknown>,
  ): Promise<void> {
    const mediaRel = mediaPathOf(manifest);
    if (mediaRel === null) throw new Error("trash manifest has no media path");
    for (const rel of manifest.originalPaths) {
      if (rel === mediaRel) continue;
      const original = vaultPath(this.directory, rel);
      const entry = this.entryPath(entryId, rel);
      const [origInfo, entryInfo] = await Promise.all([lstatOrNull(original), lstatOrNull(entry)]);
      if (origInfo && !entryInfo) await this.renameMove(original, entry);
    }
    await this.writeManifest(entryId, { ...manifest, state: "trashed" }, raw);
  }

  private async moveRestoredFiles(
    entryId: string,
    manifest: TrashManifest,
    newId: string,
    options: { hook: boolean },
  ): Promise<void> {
    const mediaRel = mediaPathOf(manifest);
    if (mediaRel === null) throw new Error("trash manifest has no media path");
    for (const rel of manifest.originalPaths) {
      if (rel === mediaRel) continue;
      const source = this.entryPath(entryId, rel);
      const sourceInfo = await lstatOrNull(source);
      if (!sourceInfo) continue;
      const targetRel = mapPathForId(rel, manifest.originalId, newId);
      const target = vaultPath(this.directory, targetRel);
      await this.placeBack(source, target);
      if (options.hook) await this.after("restore-file-moved", { path: targetRel });
    }
    const sourceMedia = this.entryPath(entryId, mediaRel);
    const targetMediaRel = mapPathForId(mediaRel, manifest.originalId, newId);
    const targetMedia = vaultPath(this.directory, targetMediaRel);
    await this.placeBack(sourceMedia, targetMedia);
    if (options.hook) await this.after("restore-media-moved", { path: targetMediaRel });
  }

  async list(): Promise<TrashEntry[]> {
    if (!(await trashDirectoryExists(this.directory))) return [];
    const entries: TrashEntry[] = [];
    for (const entryId of await this.entryIds()) {
      const read = await this.readManifest(entryId);
      if (read.status !== "ok") continue;
      const { manifest } = read;
      if (manifest.state !== "trashed" || manifest.kind !== "trash") continue;
      entries.push({
        entryId,
        assetId: manifest.assetId,
        originalId: manifest.originalId,
        title: manifest.title,
        mediaKind: manifest.mediaKind,
        bytes: manifest.bytes,
        trashedAt: manifest.trashedAt,
        expiresAt: manifest.trashedAt + TRASH_RETENTION_MS,
      });
    }
    return entries.sort((a, b) => b.trashedAt - a.trashedAt || a.entryId.localeCompare(b.entryId));
  }

  async trashItems(
    items: readonly TrashItemRef[],
    kind: TrashKind = "trash",
  ): Promise<TrashItemOutcome[]> {
    const outcomes: TrashItemOutcome[] = [];
    for (const item of items) outcomes.push(await this.trashOne(item, kind));
    return outcomes;
  }

  async restoreEntry(entryId: string): Promise<TrashRestoreOutcome> {
    if (!isTrashEntryId(entryId)) return { entryId, ok: false, reason: "not-found" };
    return withLock(this.entryLock(entryId), async () => {
      const read = await this.readManifest(entryId);
      if (read.status === "evicted") return { entryId, ok: false, reason: "evicted" };
      if (read.status !== "ok") return { entryId, ok: false, reason: "not-found" };
      const { manifest, raw } = read;
      if (manifest.kind !== "trash" || manifest.state !== "trashed") {
        return { entryId, ok: false, reason: "not-found" };
      }
      if (await this.assetIsLive(manifest.assetId)) {
        return { entryId, ok: false, reason: "already-live" };
      }
      if (this.vault.synced) {
        const probes = await this.probePathsFor(entryId, manifest.originalPaths);
        if ((await this.vault.evictedAmong(probes)).size > 0) {
          return { entryId, ok: false, reason: "evicted" };
        }
      }
      const mediaRel = mediaPathOf(manifest);
      if (mediaRel === null) return { entryId, ok: false, reason: "not-found" };
      const mediaSource = await lstatOrNull(this.entryPath(entryId, mediaRel));
      if (!mediaSource || !mediaSource.isFile()) {
        return { entryId, ok: false, reason: "not-found" };
      }
      return withLock(NAMES_LOCK, async (): Promise<TrashRestoreOutcome> => {
        if (await this.assetIsLive(manifest.assetId)) {
          return { entryId, ok: false, reason: "already-live" };
        }
        const newId = await this.vault.freeStem(manifest.originalId);
        const restoring: TrashManifest = {
          ...manifest,
          state: "restoring",
          deviceId: this.deps.deviceId,
          restoreId: newId,
        };
        await this.writeManifest(entryId, restoring, raw);
        await this.after("manifest-restoring");
        try {
          await this.moveRestoredFiles(entryId, manifest, newId, { hook: true });
          await rm(this.entryDir(entryId), { recursive: true, force: true });
          await this.after("entry-removed");
        } catch (error) {
          if (error instanceof SimulatedCrash) throw error;
          throw error;
        }
        return {
          entryId,
          ok: true,
          id: newId,
          assetId: manifest.assetId,
          renamed: newId !== manifest.originalId,
        };
      });
    });
  }

  async restoreEntries(entryIds: readonly string[]): Promise<TrashRestoreOutcome[]> {
    const outcomes: TrashRestoreOutcome[] = [];
    for (const entryId of entryIds) outcomes.push(await this.restoreEntry(entryId));
    return outcomes;
  }

  async deleteEntry(entryId: string): Promise<TrashDeleteResult> {
    if (!isTrashEntryId(entryId)) return { ok: false, reason: "not-found" };
    return withLock(this.entryLock(entryId), async () => {
      const read = await this.readManifest(entryId);
      if (read.status === "missing") return { ok: false, reason: "not-found" };
      if (read.status !== "ok") return { ok: false, reason: "unreadable" };
      if (read.manifest.state !== "trashed" || read.manifest.kind !== "trash") {
        return { ok: false, reason: "not-found" };
      }
      await rm(this.entryDir(entryId), { recursive: true, force: true });
      return { ok: true };
    });
  }

  async empty(): Promise<TrashEmptyResult> {
    if (!(await trashDirectoryExists(this.directory))) return { deleted: 0, skipped: 0 };
    let deleted = 0;
    let skipped = 0;
    for (const entryId of await this.entryIds()) {
      await withLock(this.entryLock(entryId), async () => {
        const read = await this.readManifest(entryId);
        if (read.status !== "ok") {
          skipped += 1;
          return;
        }
        if (read.manifest.state !== "trashed" || read.manifest.kind !== "trash") {
          skipped += 1;
          return;
        }
        await rm(this.entryDir(entryId), { recursive: true, force: true });
        deleted += 1;
      });
    }
    return { deleted, skipped };
  }

  /**
   * Delete `trash` entries 30 days or older, and leftover `immediate-delete` entries of this
   * device. Corrupt manifests, other devices' entries and entries mid-move are left alone; a
   * workspace without a Trash folder returns at once.
   */
  async purgeExpired(now: number = this.now()): Promise<string[]> {
    if (!(await trashDirectoryExists(this.directory))) return [];
    const purged: string[] = [];
    for (const entryId of await this.entryIds()) {
      await withLock(this.entryLock(entryId), async () => {
        const read = await this.readManifest(entryId);
        if (read.status !== "ok") return;
        const { manifest } = read;
        if (manifest.state !== "trashed") return;
        const expired =
          manifest.kind === "trash"
            ? now - manifest.trashedAt >= TRASH_RETENTION_MS
            : manifest.deviceId === this.deps.deviceId;
        if (!expired) return;
        await rm(this.entryDir(entryId), { recursive: true, force: true });
        purged.push(entryId);
      });
    }
    return purged;
  }

  /**
   * Finish or roll back every `moving` / `restoring` entry of this device left by a crash. Other
   * devices' entries are left untouched. Called at start before any window lists the vault.
   */
  async recover(): Promise<string[]> {
    if (!(await trashDirectoryExists(this.directory))) return [];
    const touched: string[] = [];
    for (const entryId of await this.entryIds()) {
      await withLock(this.entryLock(entryId), async () => {
        const read = await this.readManifest(entryId);
        if (read.status !== "ok") return;
        const { manifest, raw } = read;
        if (manifest.deviceId !== this.deps.deviceId) return;
        if (manifest.state === "moving") {
          await this.recoverMoving(entryId, manifest, raw);
          touched.push(entryId);
        } else if (manifest.state === "restoring") {
          await this.recoverRestoring(entryId, manifest, raw);
          touched.push(entryId);
        }
      });
    }
    return touched;
  }

  private async recoverMoving(
    entryId: string,
    manifest: TrashManifest,
    raw: Record<string, unknown>,
  ): Promise<void> {
    const mediaRel = mediaPathOf(manifest);
    if (mediaRel === null) return;
    const originalMedia = vaultPath(this.directory, mediaRel);
    const entryMedia = this.entryPath(entryId, mediaRel);
    const originalInfo = await lstatOrNull(originalMedia);
    const entryInfo = await lstatOrNull(entryMedia);
    if (!entryInfo && originalInfo) {
      // The media never left: roll back anything that did move and remove the entry.
      for (const rel of manifest.originalPaths) {
        const original = vaultPath(this.directory, rel);
        const entry = this.entryPath(entryId, rel);
        const [origNow, entryNow] = await Promise.all([lstatOrNull(original), lstatOrNull(entry)]);
        if (entryNow && !origNow) await this.renameMove(entry, original);
      }
      await this.removeEntryIfOnlyManifest(entryId);
      return;
    }
    if (entryInfo && !originalInfo) {
      // The media moved: the item is logically in the Trash; finish moving its companions.
      await this.finishMoving(entryId, manifest, raw);
      return;
    }
    // Both or neither present: leave it for a person rather than guess; nothing is deleted.
  }

  private async recoverRestoring(
    entryId: string,
    manifest: TrashManifest,
    raw: Record<string, unknown>,
  ): Promise<void> {
    const restoreId = manifest.restoreId;
    const mediaRel = mediaPathOf(manifest);
    if (!restoreId || mediaRel === null) return;
    const entryMedia = this.entryPath(entryId, mediaRel);
    const targetMediaRel = mapPathForId(mediaRel, manifest.originalId, restoreId);
    const targetMedia = vaultPath(this.directory, targetMediaRel);
    const entryInfo = await lstatOrNull(entryMedia);
    const targetInfo = await lstatOrNull(targetMedia);
    if (!entryInfo && targetInfo) {
      // The media returned: the restore committed; finish the remaining files and drop the entry.
      for (const rel of manifest.originalPaths) {
        if (rel === mediaRel) continue;
        const source = this.entryPath(entryId, rel);
        const sourceInfo = await lstatOrNull(source);
        if (!sourceInfo) continue;
        const targetRel = mapPathForId(rel, manifest.originalId, restoreId);
        const target = vaultPath(this.directory, targetRel);
        const targetNow = await lstatOrNull(target);
        if (!targetNow) await this.placeBack(source, target);
      }
      await this.removeEntryIfOnlyManifest(entryId);
      return;
    }
    if (entryInfo && !targetInfo) {
      // The media is still in the Trash: roll the restore back to `trashed`.
      for (const rel of manifest.originalPaths) {
        if (rel === mediaRel) continue;
        const targetRel = mapPathForId(rel, manifest.originalId, restoreId);
        const targetSrc = vaultPath(this.directory, targetRel);
        const entryDest = this.entryPath(entryId, rel);
        const [targetNow, entryNow] = await Promise.all([
          lstatOrNull(targetSrc),
          lstatOrNull(entryDest),
        ]);
        if (targetNow && !entryNow) await this.renameMove(targetSrc, entryDest);
      }
      const { restoreId: _restoreId, ...restored } = manifest;
      await this.writeManifest(entryId, { ...restored, state: "trashed" }, raw);
      return;
    }
    // Both or neither present: leave it untouched rather than delete a file that may be the
    // only copy.
  }

  /** Remove an entry folder only when it holds nothing but its manifest; never delete user data. */
  private async removeEntryIfOnlyManifest(entryId: string): Promise<void> {
    const dir = this.entryDir(entryId);
    const files = await filesInTree(dir).catch(() => [] as string[]);
    const manifest = this.manifestPath(entryId);
    if (files.some((file) => file !== manifest)) return;
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * The `kaipu-media://trash-thumb/<entryId>` target: the entry's thumbnail, or the PNG itself
 * for a screenshot that has none. Rejects a bad UUID, a symlink anywhere in the path, and an
 * evicted manifest (throws `EvictedFileError` so the protocol answers 409).
 */
export async function trashThumbnailPath(
  vault: LibraryVault,
  entryId: string,
): Promise<string | null> {
  if (!isTrashEntryId(entryId)) return null;
  const dir = join(vault.directory, META_DIR, "trash", entryId);
  const manifestAbs = join(dir, "manifest.json");
  if (!(await isRegularFileNoSymlink(vault.directory, manifestAbs))) return null;
  let raw: string;
  try {
    raw = await vault.readTextBounded(manifestAbs);
  } catch (error) {
    if (error instanceof EvictedFileError) throw error;
    return null;
  }
  let manifest: TrashManifest | null;
  try {
    manifest = parseManifest(JSON.parse(raw));
  } catch {
    return null;
  }
  if (!manifest || manifest.state !== "trashed") return null;
  const mediaRel = mediaPathOf(manifest);
  if (mediaRel === null) return null;
  const thumb = join(dir, ...`.kaipu/${manifest.originalId}.jpg`.split("/"));
  if (await isRegularFileNoSymlink(vault.directory, thumb)) return thumb;
  if (manifest.mediaKind === "screenshot") {
    const media = join(dir, ...mediaRel.split("/"));
    if (await isRegularFileNoSymlink(vault.directory, media)) return media;
  }
  return null;
}
