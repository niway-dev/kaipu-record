import { randomUUID } from "node:crypto";
import type { Stats } from "node:fs";
import { lstat, mkdir, readdir, rename, rm, rmdir, utimes } from "node:fs/promises";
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
import { isReservedStem } from "./file-stem";
import { withItemLock } from "./item-lock";
import { sha256FileBase64 } from "./content-hash";
import { isPlainItemId, LibraryVault, MEDIA_EXTS, META_DIR, NAMES_LOCK } from "./library-vault";
import { placeByRename, placeNoReplace, removeIfSame, takenError } from "./safe-place";

export type TrashManifestState = "moving" | "trashed" | "restoring";

export interface TrashManifest {
  version: 1;
  state: TrashManifestState;
  kind: TrashKind;
  deviceId: string;
  assetId: string;
  originalId: string;
  /** Vault-relative POSIX paths of the media, companions and assets folder. */
  originalPaths: string[];
  trashedAt: number;
  bytes: number;
  title: string;
  mediaKind: TrashEntry["mediaKind"];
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

export class SimulatedCrash extends Error {
  constructor(readonly step: TrashStep) {
    super(`simulated crash after ${step}`);
    this.name = "SimulatedCrash";
  }
}

export interface TrashDeps {
  workspaceId?: string;
  deviceId: string;
  now?: () => number;
  hooks?: TrashHooks;
  isExporting?: () => boolean;
  isRecording?: () => boolean;
  isOpenInEditor?: (id: string, assetId: string) => boolean;
  draggedJustNow?: (id: string) => boolean;
  /** Test seam for a failing or locked rename while moving files. */
  renameFile?: (from: string, to: string) => Promise<void>;
}

const LOCKED_CODES = new Set(["EPERM", "EBUSY", "EACCES", "ETXTBSY"]);
const RENAME_DELAYS_MS = [150, 400, 900];
const sleepFor = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | null)?.code;
}

function symlinkError(path: string): Error {
  return Object.assign(new Error(`refusing symlink in the Trash path: "${path}"`), {
    code: "ELOOP",
    path,
  });
}

function skip(id: string, assetId: string, reason: TrashSkipReason): TrashItemOutcome {
  return { id, assetId, ok: false, reason };
}

export async function trashDirectoryExists(directory: string): Promise<boolean> {
  const meta = join(directory, META_DIR);
  try {
    const metaInfo = await lstat(meta);
    if (metaInfo.isSymbolicLink() || !metaInfo.isDirectory()) return false;
    const trashInfo = await lstat(join(meta, "trash"));
    return trashInfo.isDirectory() && !trashInfo.isSymbolicLink();
  } catch {
    return false;
  }
}

/** Remove a directory tree only if it holds no files; returns whether it is gone. */
async function removeEmptyTree(dir: string): Promise<boolean> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (error) {
    return errorCode(error) === "ENOENT";
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
    if (!(await removeEmptyTree(join(dir, entry.name)))) return false;
  }
  try {
    await rmdir(dir);
    return true;
  } catch (error) {
    return errorCode(error) === "ENOENT";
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

function mapPathForId(rel: string, originalId: string, newId: string): string {
  if (rel.startsWith(".kaipu/")) {
    const rest = rel.slice(".kaipu/".length);
    if (!rest.startsWith(originalId)) throw new Error(`unexpected companion path "${rel}"`);
    return `.kaipu/${newId}${rest.slice(originalId.length)}`;
  }
  if (!rel.startsWith(originalId)) throw new Error(`unexpected media path "${rel}"`);
  return `${newId}${rel.slice(originalId.length)}`;
}

/** lstat every component below `root`; throws on a symlink, returns null on a missing path. */
async function safeLstat(root: string, abs: string): Promise<Stats | null> {
  const rel = relative(root, abs);
  if (rel === "") return lstat(root);
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new Error(`path outside the vault: "${abs}"`);
  }
  let current = root;
  let info: Stats | null = null;
  const parts = rel.split(sep);
  for (let index = 0; index < parts.length; index += 1) {
    current = join(current, parts[index]!);
    try {
      info = await lstat(current);
    } catch (error) {
      const code = errorCode(error);
      if (code === "ENOENT" || code === "ENOTDIR") return null;
      throw error;
    }
    if (info.isSymbolicLink()) throw symlinkError(current);
    if (index < parts.length - 1 && !info.isDirectory()) return null;
  }
  return info;
}

function parseManifest(value: unknown, vault: LibraryVault): TrashManifest | null {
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
  if (isReservedStem(v.originalId)) return null;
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
  const allowedCompanions = new Set(
    Object.values(vault.companionPaths(originalId)).map((path) =>
      relativeInVault(vault.directory, path),
    ),
  );
  for (const rel of originalPaths) {
    if (rel === mediaRel) continue;
    if (!allowedCompanions.has(rel)) return null;
  }
  if (typeof v.trashedAt !== "number" || !Number.isFinite(v.trashedAt) || v.trashedAt < 0)
    return null;
  if (typeof v.bytes !== "number" || !Number.isFinite(v.bytes) || v.bytes < 0) return null;
  if (typeof v.title !== "string") return null;
  const mediaKind = v.mediaKind;
  if (mediaKind !== "recording" && mediaKind !== "screenshot" && mediaKind !== "gif") return null;
  const restoreId = v.restoreId;
  if (
    restoreId !== undefined &&
    (typeof restoreId !== "string" || !isPlainItemId(restoreId) || isReservedStem(restoreId))
  ) {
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
  let info: Stats;
  try {
    info = await lstat(path);
  } catch (error) {
    if (errorCode(error) === "ENOENT" || errorCode(error) === "ENOTDIR") return [];
    throw error;
  }
  if (!info.isDirectory()) return [path];
  const found: string[] = [];
  for (const name of await readdir(path)) found.push(...(await filesInTree(join(path, name))));
  return found;
}

async function isRegularFileNoSymlink(root: string, abs: string): Promise<boolean> {
  try {
    const info = await safeLstat(root, abs);
    return info !== null && info.isFile();
  } catch {
    return false;
  }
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

  private lstat(path: string): Promise<Stats | null> {
    return safeLstat(this.directory, path);
  }

  private async after(step: TrashStep, detail?: { path?: string }): Promise<void> {
    await this.deps.hooks?.after?.(step, detail);
  }

  private async entryIds(): Promise<string[]> {
    if (!(await trashDirectoryExists(this.directory))) return [];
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
    let trashInfo: Stats | null;
    try {
      trashInfo = await this.lstat(this.trashDir);
    } catch {
      return { status: "invalid" };
    }
    if (!trashInfo) return { status: "missing" };
    if (!trashInfo.isDirectory()) return { status: "invalid" };
    let dirInfo: Stats | null;
    try {
      dirInfo = await this.lstat(this.entryDir(entryId));
    } catch {
      return { status: "invalid" };
    }
    if (!dirInfo) return { status: "missing" };
    if (!dirInfo.isDirectory()) return { status: "invalid" };
    let info: Stats | null;
    try {
      info = await this.lstat(this.manifestPath(entryId));
    } catch {
      return { status: "invalid" };
    }
    if (!info) return { status: "missing" };
    if (!info.isFile()) return { status: "invalid" };
    let rawText: string;
    try {
      rawText = await this.vault.readTextBounded(this.manifestPath(entryId));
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
    const manifest = parseManifest(parsed, this.vault);
    if (!manifest) return { status: "invalid" };
    return { status: "ok", manifest, raw: parsed as Record<string, unknown> };
  }

  private async writeManifest(
    entryId: string,
    manifest: TrashManifest,
    raw?: Record<string, unknown>,
  ): Promise<void> {
    const meta = join(this.directory, META_DIR);
    const metaInfo = await this.lstat(meta);
    if (metaInfo && !metaInfo.isDirectory()) throw new Error(`not a directory: ${meta}`);
    if (!metaInfo) await mkdir(meta, { recursive: true });
    const trashInfo = await this.lstat(this.trashDir);
    if (trashInfo && !trashInfo.isDirectory()) {
      throw new Error(`not a directory: ${this.trashDir}`);
    }
    if (!trashInfo) await mkdir(this.trashDir, { recursive: true });
    const dir = this.entryDir(entryId);
    const dirInfo = await this.lstat(dir);
    if (dirInfo && !dirInfo.isDirectory()) throw new Error(`not a directory: ${dir}`);
    if (!dirInfo) await mkdir(dir);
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
      return true;
    }
  }

  private async ensureParentDirectory(to: string): Promise<Stats> {
    const parent = dirname(to);
    let parentInfo = await this.lstat(parent);
    if (!parentInfo) {
      await mkdir(parent, { recursive: true });
      parentInfo = await this.lstat(parent);
    }
    if (!parentInfo || !parentInfo.isDirectory()) {
      throw new Error(`not a directory: ${parent}`);
    }
    return parentInfo;
  }

  private async renameMove(from: string, to: string): Promise<void> {
    const parentInfo = await this.ensureParentDirectory(to);
    const sourceInfo = await this.lstat(from);
    if (!sourceInfo) {
      throw Object.assign(new Error(`"${from}" does not exist`), { code: "ENOENT", path: from });
    }
    if (sourceInfo.dev !== parentInfo.dev) {
      throw Object.assign(new Error(`"${from}" is on another device than "${to}"`), {
        code: "EXDEV",
        path: from,
      });
    }
    if (await this.lstat(to)) throw takenError(to);
    const renameFile = this.deps.renameFile ?? rename;
    let lastError: unknown;
    for (let attempt = 0; attempt <= RENAME_DELAYS_MS.length; attempt += 1) {
      try {
        await renameFile(from, to);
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

  private async placeBack(from: string, to: string): Promise<void> {
    const parentInfo = await this.ensureParentDirectory(to);
    const info = await this.lstat(from);
    if (!info) {
      throw Object.assign(new Error(`"${from}" does not exist`), { code: "ENOENT", path: from });
    }
    if (await this.lstat(to)) throw takenError(to);
    if (info.dev !== parentInfo.dev) {
      throw Object.assign(new Error(`"${from}" is on another device than "${to}"`), {
        code: "EXDEV",
        path: from,
      });
    }
    if (info.isDirectory()) {
      await this.renameMove(from, to);
      return;
    }
    const placed = this.vault.synced
      ? await placeByRename(from, to, { intoSynced: true })
      : await placeNoReplace(from, to, { stuck: "rollback" });
    if (placed === "taken") throw takenError(to);
    await utimes(to, info.atime, info.mtime).catch(() => {});
  }

  private async probePathsFor(entryId: string | null, rels: string[]): Promise<string[]> {
    const base = entryId === null ? this.directory : this.entryDir(entryId);
    const paths: string[] = [];
    for (const rel of rels) {
      const abs = vaultPath(base, rel);
      const info = await this.lstat(abs);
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
      try {
        const info = await this.lstat(path);
        if (!info) continue;
        if (!info.isFile()) return "used";
      } catch {
        return "used";
      }
      let raw: string;
      try {
        raw = await this.vault.readTextBounded(path);
      } catch (error) {
        if (errorCode(error) === "ENOENT") continue;
        if (error instanceof EvictedFileError) return "evicted";
        return "used";
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        return "used";
      }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return "used";
      const scene = (parsed as Record<string, unknown>)["scene"];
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
    const info = await this.lstat(mediaPath);
    if (!info || !info.isFile()) throw new Error(`no media file for "${id}"`);
    const paths: { rel: string; abs: string }[] = [{ rel: mediaRel, abs: mediaPath }];
    let bytes = info.size;
    const companions = this.vault.companionPaths(id);
    for (const abs of Object.values(companions)) {
      const companionInfo = await this.lstat(abs);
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
    await this.assertMetaSafe();
    let id = await this.resolveAssetId(ref.assetId);
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (id === null) return skip(ref.id, ref.assetId, "not-found");
      const currentId = id;
      const locked = await withItemLock(this.workspaceId, currentId, () =>
        withLock(
          NAMES_LOCK,
          async (): Promise<{ outcome: TrashItemOutcome } | { renamedTo: string }> => {
            const liveId = await this.resolveAssetId(ref.assetId);
            if (liveId === null) return { outcome: skip(currentId, ref.assetId, "not-found") };
            if (liveId !== currentId) return { renamedTo: liveId };
            return { outcome: await this.trashLocked(currentId, ref.assetId, kind) };
          },
        ),
      );
      if ("renamedTo" in locked) {
        id = locked.renamedTo;
        continue;
      }
      return locked.outcome;
    }
    return skip(id ?? ref.id, ref.assetId, "not-found");
  }

  private async assertMetaSafe(): Promise<void> {
    const metaInfo = await this.lstat(join(this.directory, META_DIR));
    if (metaInfo && !metaInfo.isDirectory()) {
      throw new Error(`not a directory: ${join(this.directory, META_DIR)}`);
    }
    const trashInfo = await this.lstat(this.trashDir);
    if (trashInfo && !trashInfo.isDirectory()) {
      throw new Error(`not a directory: ${this.trashDir}`);
    }
  }

  private async hasMultipleMediaFiles(id: string): Promise<boolean> {
    let count = 0;
    for (const ext of MEDIA_EXTS) {
      if (await this.lstat(join(this.directory, `${id}${ext}`))) {
        count += 1;
        if (count > 1) return true;
      }
    }
    return false;
  }

  private async trashLocked(
    id: string,
    assetId: string,
    kind: TrashKind,
  ): Promise<TrashItemOutcome> {
    await this.assertMetaSafe();
    const item = await this.vault.describe(id);
    if (!item || item.metadataIssue || item.assetId !== assetId) {
      return skip(id, assetId, "not-found");
    }
    if (isReservedStem(id)) return skip(id, assetId, "not-found");
    if (this.deps.isOpenInEditor?.(id, assetId)) return skip(id, assetId, "open-in-editor");
    if (this.deps.isExporting?.()) return skip(id, assetId, "exporting");
    if (this.deps.isRecording?.()) return skip(id, assetId, "recording");
    if (this.deps.draggedJustNow?.(id)) return skip(id, assetId, "dragging");
    if ((await this.vault.sharesCompanionsWith(id)) !== null) {
      return skip(id, assetId, "shared-companions");
    }
    if (await this.hasMultipleMediaFiles(id)) {
      return skip(id, assetId, "shared-companions");
    }
    const project = await this.usedByProject(id, assetId);
    if (project === "evicted") return skip(id, assetId, "evicted");
    if (project === "used") return skip(id, assetId, "used-by-project");

    // Sidecar writers (tags, meta, identity) serialize on this lock. Hold it from the
    // snapshot through the sidecar move so a write that read the old sidecar cannot land
    // after the move and recreate an orphan at the old stem. NAMES_LOCK is already held
    // (it is always taken before a sidecar lock), so the lock order has no cycle.
    return withLock(this.vault.sidecarPath(id), async (): Promise<TrashItemOutcome> => {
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
      const existingTrash = await this.lstat(this.trashDir);
      if (!existingTrash) await mkdir(this.trashDir, { recursive: true });
      const trashInfo = await this.lstat(this.trashDir);
      if (!trashInfo || !trashInfo.isDirectory()) {
        throw new Error(`not a directory: ${this.trashDir}`);
      }
      const entryDir = this.entryDir(entryId);
      await mkdir(entryDir);
      const vaultInfo = await this.lstat(this.directory);
      const entryInfo = await this.lstat(entryDir);
      if (!vaultInfo || !entryInfo || vaultInfo.dev !== entryInfo.dev) {
        await rm(entryDir, { recursive: true, force: true }).catch(() => {});
        throw Object.assign(new Error(`the Trash folder is on another device than the vault`), {
          code: "EXDEV",
        });
      }

      const mediaRel = source.paths[0]!.rel;
      let mediaMoved = false;
      let manifestTrashed = false;
      const trashed: TrashManifest = { ...manifest, state: "trashed" };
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
        await this.writeManifest(entryId, trashed);
        manifestTrashed = true;
        await this.after("manifest-trashed");
      } catch (error) {
        if (error instanceof SimulatedCrash) throw error;
        if (manifestTrashed) throw error;
        if (!mediaMoved) {
          try {
            await this.lstat(entryDir);
            await rm(entryDir, { recursive: true, force: true });
          } catch {
            // Leave the manifest for startup recovery.
          }
          throw error;
        }
        let rolledBack = false;
        try {
          await this.rollbackMoving(entryId, manifest);
          rolledBack = true;
        } catch (rollbackError) {
          console.error(`[trash] rollback of "${id}" failed`, rollbackError);
        }
        if (rolledBack) throw error;
        const mediaInEntry = await this.entryMediaExists(entryId, mediaRel);
        const mediaLive = (await this.lstat(vaultPath(this.directory, mediaRel))) !== null;
        if (mediaInEntry && !mediaLive) {
          try {
            await this.finishMoving(entryId, manifest);
          } catch (finishError) {
            console.error(`[trash] could not finish trashing "${id}"`, finishError);
            throw error;
          }
          if (kind === "immediate-delete") {
            if (!(await this.removeTrashedEntry(entryId, trashed))) {
              return { id, assetId, ok: false, reason: "failed" };
            }
            await this.after("entry-removed");
          }
          return { id, assetId, ok: true, entryId };
        }
        throw error;
      }
      if (kind === "immediate-delete") {
        if (!(await this.removeTrashedEntry(entryId, trashed))) {
          return { id, assetId, ok: false, reason: "failed" };
        }
        await this.after("entry-removed");
      }
      return { id, assetId, ok: true, entryId };
    });
  }

  /**
   * Remove a trashed entry in an order that can be retried: only paths the manifest names,
   * then the manifest, then the now-empty folder. The manifest stays until every accounted
   * path is gone, so a partial failure leaves it for purge; unknown files are never deleted.
   */
  private async removeTrashedEntry(entryId: string, manifest: TrashManifest): Promise<boolean> {
    const dir = this.entryDir(entryId);
    const manifestFile = this.manifestPath(entryId);
    try {
      const paths: string[] = [];
      for (const rel of manifest.originalPaths) {
        const path = this.entryPath(entryId, rel);
        // Validate every component below the vault root (including nested `.kaipu`):
        // safeLstat throws on a symlink, so an entry cannot redirect rm outside.
        await this.lstat(path);
        paths.push(path);
      }
      await this.lstat(manifestFile);
      for (const path of paths) {
        await rm(path, { recursive: true, force: true });
      }
      const remaining = await filesInTree(dir);
      if (remaining.some((file) => file !== manifestFile)) {
        console.error(
          `[trash] entry "${entryId}" holds files its manifest does not account for; kept`,
        );
        return false;
      }
      await rm(manifestFile, { force: true });
      if (!(await removeEmptyTree(dir))) {
        console.error(`[trash] could not remove entry folder "${entryId}"`);
        return false;
      }
      return true;
    } catch (error) {
      console.error(`[trash] could not remove entry "${entryId}"`, error);
      return false;
    }
  }

  /** Remove an entry folder whose manifest is gone, only when it holds no files at all. */
  private async removeEmptyEntryDir(entryId: string): Promise<boolean> {
    const dir = this.entryDir(entryId);
    try {
      const info = await this.lstat(dir);
      if (!info || !info.isDirectory()) return false;
      const files = await filesInTree(dir);
      if (files.length > 0) {
        console.error(`[trash] entry "${entryId}" has no manifest and holds files; kept`);
        return false;
      }
      return await removeEmptyTree(dir);
    } catch {
      return false;
    }
  }

  private async entryMediaExists(entryId: string, mediaRel: string): Promise<boolean> {
    try {
      const info = await this.lstat(this.entryPath(entryId, mediaRel));
      return info !== null && info.isFile();
    } catch {
      return false;
    }
  }

  private async finishMoving(
    entryId: string,
    manifest: TrashManifest,
    raw?: Record<string, unknown>,
  ): Promise<void> {
    const mediaRel = mediaPathOf(manifest);
    if (mediaRel === null || !(await this.entryMediaExists(entryId, mediaRel))) {
      throw new Error(`cannot finish trashing "${manifest.originalId}": media is not in the entry`);
    }
    for (const rel of manifest.originalPaths) {
      if (rel === mediaRel) continue;
      const original = vaultPath(this.directory, rel);
      const entry = this.entryPath(entryId, rel);
      const [origInfo, entryInfo] = await Promise.all([this.lstat(original), this.lstat(entry)]);
      if (origInfo && !entryInfo) await this.renameMove(original, entry);
    }
    await this.writeManifest(entryId, { ...manifest, state: "trashed" }, raw);
  }

  private async rollbackMoving(entryId: string, manifest: TrashManifest): Promise<void> {
    const mediaRel = mediaPathOf(manifest);
    if (mediaRel === null) throw new Error("trash manifest has no media path");
    const rels = [...manifest.originalPaths.filter((rel) => rel !== mediaRel), mediaRel];
    const moves: { entry: string; original: string }[] = [];
    for (const rel of rels) {
      const entry = this.entryPath(entryId, rel);
      const original = vaultPath(this.directory, rel);
      const [entryInfo, origInfo] = await Promise.all([this.lstat(entry), this.lstat(original)]);
      if (entryInfo && origInfo) {
        throw new Error(`cannot roll back "${rel}": both copies exist`);
      }
      if (entryInfo && !origInfo) moves.push({ entry, original });
    }
    for (const move of moves) await this.renameMove(move.entry, move.original);
    try {
      await this.removeEntryIfOnlyManifest(entryId);
    } catch (error) {
      console.error(`[trash] could not remove rolled-back entry "${entryId}"`, error);
    }
  }

  /**
   * Remove `removePath` only when it is proven to be the same file as `keepPath`: same
   * device + inode, or byte-identical content with both files unchanged while hashed. Any
   * uncertainty (different bytes, unreadable, a directory, a failed unlink) keeps both.
   */
  private async removeCopyIfSame(removePath: string, keepPath: string): Promise<boolean> {
    try {
      const [before, keepBefore] = await Promise.all([
        lstat(removePath, { bigint: true }),
        lstat(keepPath, { bigint: true }),
      ]);
      if (!before.isFile() || !keepBefore.isFile()) return false;
      if (before.dev === keepBefore.dev && before.ino === keepBefore.ino) {
        return removeIfSame(removePath, { dev: before.dev, ino: before.ino });
      }
      if (before.size !== keepBefore.size) return false;
      if ((await this.vault.evictedAmong([removePath, keepPath])).size > 0) return false;
      const [removeHash, keepHash] = await Promise.all([
        sha256FileBase64(removePath),
        sha256FileBase64(keepPath),
      ]);
      if (removeHash !== keepHash) return false;
      const [after, keepAfter] = await Promise.all([
        lstat(removePath, { bigint: true }),
        lstat(keepPath, { bigint: true }),
      ]);
      if (
        after.dev !== before.dev ||
        after.ino !== before.ino ||
        after.size !== before.size ||
        after.mtimeNs !== before.mtimeNs ||
        keepAfter.dev !== keepBefore.dev ||
        keepAfter.ino !== keepBefore.ino ||
        keepAfter.size !== keepBefore.size ||
        keepAfter.mtimeNs !== keepBefore.mtimeNs
      ) {
        return false;
      }
      return removeIfSame(removePath, { dev: before.dev, ino: before.ino });
    } catch {
      return false;
    }
  }

  private async rollbackRestoring(
    entryId: string,
    manifest: TrashManifest,
    raw: Record<string, unknown>,
  ): Promise<void> {
    const restoreId = manifest.restoreId;
    if (!restoreId) throw new Error("restoring manifest has no restoreId");
    const mediaRel = mediaPathOf(manifest);
    if (mediaRel === null) throw new Error("trash manifest has no media path");
    const rels = [mediaRel, ...manifest.originalPaths.filter((rel) => rel !== mediaRel)];
    const moves: { target: string; entry: string }[] = [];
    for (const rel of rels) {
      const targetRel = mapPathForId(rel, manifest.originalId, restoreId);
      const target = vaultPath(this.directory, targetRel);
      const entry = this.entryPath(entryId, rel);
      const [targetInfo, entryInfo] = await Promise.all([this.lstat(target), this.lstat(entry)]);
      if (targetInfo && entryInfo) {
        // Both copies exist (crash or failed placement): roll back keeps the entry copy and
        // removes the target copy only when it is proven identical. A differing file is left
        // alone; the entry still returns to `trashed` and restore can pick another stem.
        await this.removeCopyIfSame(target, entry);
        continue;
      }
      if (targetInfo && !entryInfo) moves.push({ target, entry });
    }
    for (const move of moves) await this.renameMove(move.target, move.entry);
    const { restoreId: _restoreId, ...rest } = manifest;
    await this.writeManifest(entryId, { ...rest, state: "trashed" }, raw);
  }

  private async finishRestoringCommitted(
    entryId: string,
    manifest: TrashManifest,
    restoreId: string,
    raw: Record<string, unknown>,
  ): Promise<void> {
    const mediaRel = mediaPathOf(manifest);
    if (mediaRel === null) throw new Error("trash manifest has no media path");
    // The media is live: only move forward, never pull it back into Trash or overwrite.
    let conflict = false;
    for (const rel of manifest.originalPaths) {
      if (rel === mediaRel) continue;
      const source = this.entryPath(entryId, rel);
      const sourceInfo = await this.lstat(source);
      if (!sourceInfo) continue;
      const target = vaultPath(this.directory, mapPathForId(rel, manifest.originalId, restoreId));
      const targetInfo = await this.lstat(target);
      if (!targetInfo) {
        await this.placeBack(source, target);
        continue;
      }
      // Both copies exist: keep the live target, remove the entry copy only when identical.
      if (!sourceInfo.isFile() || !targetInfo.isFile()) {
        conflict = true;
        continue;
      }
      if (!(await this.removeCopyIfSame(source, target))) conflict = true;
    }
    if (conflict) {
      const { restoreId: _restoreId, ...rest } = manifest;
      await this.writeManifest(entryId, { ...rest, state: "trashed" }, raw);
      return;
    }
    try {
      await this.removeEntryIfOnlyManifest(entryId);
    } catch (error) {
      console.error(`[trash] could not remove restored entry "${entryId}"`, error);
    }
  }

  /**
   * Remove the entry after a completed restore, deleting only files that belong to the
   * restored manifest (or set-aside copies of them whose live target exists). Anything else
   * is left on disk.
   */
  private async removeRestoredEntry(
    entryId: string,
    manifest: TrashManifest,
    restoreId: string,
  ): Promise<boolean> {
    const dir = this.entryDir(entryId);
    const manifestFile = this.manifestPath(entryId);
    try {
      const info = await this.lstat(dir);
      if (!info || !info.isDirectory()) return false;
      const files = await filesInTree(dir);
      const allowed: { entry: string; targetExists: boolean }[] = [];
      for (const rel of manifest.originalPaths) {
        const entry = this.entryPath(entryId, rel);
        const target = vaultPath(this.directory, mapPathForId(rel, manifest.originalId, restoreId));
        const targetExists = (await this.lstat(target).catch(() => null)) !== null;
        allowed.push({ entry, targetExists });
      }
      const ok = files.every((file) => {
        if (file === manifestFile) return true;
        return allowed.some(({ entry, targetExists }) => {
          if (!targetExists) return false;
          return (
            file === entry ||
            file.startsWith(`${entry}${sep}`) ||
            file === `${entry}.placed.json` ||
            (file.startsWith(`${entry}-`) && file.endsWith(".placed"))
          );
        });
      });
      if (!ok) {
        console.error(`[trash] restored entry "${entryId}" holds a file outside the restore; kept`);
        return false;
      }
      await rm(dir, { recursive: true, force: true });
      return true;
    } catch {
      return false;
    }
  }

  private async settleNonTrashed(
    entryId: string,
    manifest: TrashManifest,
    raw: Record<string, unknown>,
  ): Promise<{ kind: "trashed" } | { kind: "live"; id: string }> {
    const mediaRel = mediaPathOf(manifest);
    if (mediaRel === null) throw new Error("trash manifest has no media path");
    if (manifest.state === "moving") {
      const entryMedia = await this.entryMediaExists(entryId, mediaRel);
      const originalMedia = await this.lstat(vaultPath(this.directory, mediaRel));
      if (!entryMedia && !originalMedia) throw new Error("moving entry has no media");
      await this.rollbackMoving(entryId, manifest);
      return { kind: "live", id: manifest.originalId };
    }
    const restoreId = manifest.restoreId;
    if (!restoreId) throw new Error("restoring entry has no restoreId");
    const entryMedia = await this.entryMediaExists(entryId, mediaRel);
    const targetRel = mapPathForId(mediaRel, manifest.originalId, restoreId);
    const targetMedia = await this.lstat(vaultPath(this.directory, targetRel));
    if (entryMedia) {
      await this.rollbackRestoring(entryId, manifest, raw);
      return { kind: "trashed" };
    }
    if (targetMedia) {
      await this.finishRestoringCommitted(entryId, manifest, restoreId, raw);
      return { kind: "live", id: restoreId };
    }
    throw new Error("restoring entry has no media");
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
      const sourceInfo = await this.lstat(source);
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
      if (manifest.kind !== "trash") continue;
      let visible = manifest.state === "trashed";
      if (!visible && (manifest.state === "restoring" || manifest.state === "moving")) {
        if (manifest.deviceId !== this.deps.deviceId) continue;
        const mediaRel = mediaPathOf(manifest);
        visible = mediaRel !== null && (await this.entryMediaExists(entryId, mediaRel));
      }
      if (!visible) continue;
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
    for (const item of items) {
      try {
        outcomes.push(await this.trashOne(item, kind));
      } catch (error) {
        if (error instanceof SimulatedCrash) throw error;
        console.error(`[trash] trash of "${item.id}" failed`, error);
        outcomes.push({ id: item.id, assetId: item.assetId, ok: false, reason: "failed" });
      }
    }
    return outcomes;
  }

  async restoreEntry(entryId: string): Promise<TrashRestoreOutcome> {
    if (!isTrashEntryId(entryId)) return { entryId, ok: false, reason: "not-found" };
    return withLock(this.entryLock(entryId), async () => {
      let read = await this.readManifest(entryId);
      if (read.status === "evicted") return { entryId, ok: false, reason: "evicted" };
      if (read.status !== "ok") return { entryId, ok: false, reason: "not-found" };
      let { manifest, raw } = read;
      if (manifest.kind !== "trash") return { entryId, ok: false, reason: "not-found" };

      if (manifest.state !== "trashed") {
        if (manifest.deviceId !== this.deps.deviceId) {
          return { entryId, ok: false, reason: "not-found" };
        }
        const itemId = manifest.state === "moving" ? manifest.originalId : manifest.restoreId;
        if (!itemId) return { entryId, ok: false, reason: "not-found" };
        let settled: { kind: "trashed" } | { kind: "live"; id: string };
        try {
          settled = await withItemLock(this.workspaceId, itemId, () =>
            withLock(NAMES_LOCK, async () => {
              const fresh = await this.readManifest(entryId);
              if (fresh.status !== "ok" || fresh.manifest.kind !== "trash") {
                throw new Error("entry changed while settling");
              }
              if (fresh.manifest.deviceId !== this.deps.deviceId) {
                throw new Error("entry belongs to another device");
              }
              if (fresh.manifest.state === "trashed") return { kind: "trashed" as const };
              return this.settleNonTrashed(entryId, fresh.manifest, fresh.raw);
            }),
          );
        } catch (error) {
          if (error instanceof SimulatedCrash) throw error;
          console.error(`[trash] settling entry "${entryId}" failed`, error);
          return { entryId, ok: false, reason: "failed" };
        }
        if (settled.kind === "live") {
          return {
            entryId,
            ok: true,
            id: settled.id,
            assetId: manifest.assetId,
            renamed: settled.id !== manifest.originalId,
          };
        }
        read = await this.readManifest(entryId);
        if (read.status === "evicted") return { entryId, ok: false, reason: "evicted" };
        if (
          read.status !== "ok" ||
          read.manifest.kind !== "trash" ||
          read.manifest.state !== "trashed"
        ) {
          return { entryId, ok: false, reason: "not-found" };
        }
        manifest = read.manifest;
        raw = read.raw;
      }

      if (manifest.state !== "trashed") return { entryId, ok: false, reason: "not-found" };
      const mediaRel = mediaPathOf(manifest);
      if (mediaRel === null) return { entryId, ok: false, reason: "not-found" };
      if (await this.assetIsLive(manifest.assetId)) {
        return { entryId, ok: false, reason: "already-live" };
      }
      if (this.vault.synced) {
        const probes = await this.probePathsFor(entryId, manifest.originalPaths);
        if ((await this.vault.evictedAmong(probes)).size > 0) {
          return { entryId, ok: false, reason: "evicted" };
        }
      }
      const mediaSource = await this.lstat(this.entryPath(entryId, mediaRel));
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
        } catch (error) {
          if (error instanceof SimulatedCrash) throw error;
          try {
            await this.rollbackRestoring(entryId, restoring, raw);
          } catch (rollbackError) {
            console.error(`[trash] rollback of entry "${entryId}" failed`, rollbackError);
          }
          return { entryId, ok: false, reason: "failed" };
        }
        const removed = await this.removeRestoredEntry(entryId, manifest, newId);
        if (!removed) {
          console.error(`[trash] could not remove restored entry "${entryId}"`);
        }
        await this.after("entry-removed");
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
    for (const entryId of entryIds) {
      try {
        outcomes.push(await this.restoreEntry(entryId));
      } catch (error) {
        if (error instanceof SimulatedCrash) throw error;
        console.error(`[trash] restore of entry "${entryId}" failed`, error);
        outcomes.push({ entryId, ok: false, reason: "failed" });
      }
    }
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

  private async purgeEntries(now: number, includeTrash: boolean): Promise<string[]> {
    if (!(await trashDirectoryExists(this.directory))) return [];
    const purged: string[] = [];
    for (const entryId of await this.entryIds()) {
      await withLock(this.entryLock(entryId), async () => {
        const read = await this.readManifest(entryId);
        if (read.status === "missing") {
          // A crash can leave an entry folder behind without its manifest (the manifest is
          // removed last). Clean it only when it holds no files; otherwise it is not ours.
          if (await this.removeEmptyEntryDir(entryId)) purged.push(entryId);
          return;
        }
        if (read.status !== "ok") return;
        const { manifest } = read;
        if (manifest.state !== "trashed") return;
        const expired =
          manifest.kind === "trash"
            ? includeTrash && now - manifest.trashedAt >= TRASH_RETENTION_MS
            : manifest.deviceId === this.deps.deviceId;
        if (!expired) return;
        if (await this.removeTrashedEntry(entryId, manifest)) purged.push(entryId);
      });
    }
    return purged;
  }

  async purgeExpired(now: number = this.now()): Promise<string[]> {
    return this.purgeEntries(now, true);
  }

  async purgeImmediateDeletes(now: number = this.now()): Promise<string[]> {
    return this.purgeEntries(now, false);
  }

  async recover(): Promise<{ touched: string[]; failed: string[] }> {
    if (!(await trashDirectoryExists(this.directory))) return { touched: [], failed: [] };
    const touched: string[] = [];
    const failed: string[] = [];
    for (const entryId of await this.entryIds()) {
      try {
        await withLock(this.entryLock(entryId), async () => {
          const first = await this.readManifest(entryId);
          if (first.status !== "ok") return;
          if (first.manifest.deviceId !== this.deps.deviceId) return;
          const state = first.manifest.state;
          if (state !== "moving" && state !== "restoring") return;
          const itemId = state === "moving" ? first.manifest.originalId : first.manifest.restoreId;
          if (!itemId) return;
          await withItemLock(this.workspaceId, itemId, () =>
            withLock(NAMES_LOCK, async () => {
              const read = await this.readManifest(entryId);
              if (read.status !== "ok") return;
              const { manifest, raw } = read;
              if (manifest.deviceId !== this.deps.deviceId || manifest.state !== state) return;
              if (manifest.state === "moving") await this.recoverMoving(entryId, manifest, raw);
              else if (manifest.state === "restoring") {
                await this.recoverRestoring(entryId, manifest, raw);
              }
            }),
          );
          touched.push(entryId);
        });
      } catch (error) {
        console.error(`[trash] recovery of entry "${entryId}" failed`, error);
        failed.push(entryId);
      }
    }
    return { touched, failed };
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
    const originalInfo = await this.lstat(originalMedia);
    const entryInfo = await this.lstat(entryMedia);
    if (!entryInfo && originalInfo) {
      await this.rollbackMoving(entryId, manifest);
      return;
    }
    if (entryInfo && !originalInfo) {
      await this.finishMoving(entryId, manifest, raw);
    }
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
    const entryInfo = await this.lstat(entryMedia);
    const targetInfo = await this.lstat(targetMedia);
    if (entryInfo) {
      // Either still in the entry or in both places: roll back, reconciling any identical
      // duplicate and returning a differing pair's entry copy to `trashed`.
      await this.rollbackRestoring(entryId, manifest, raw);
      return;
    }
    if (targetInfo) {
      await this.finishRestoringCommitted(entryId, manifest, restoreId, raw);
      return;
    }
  }

  private async removeEntryIfOnlyManifest(entryId: string): Promise<boolean> {
    if (!(await trashDirectoryExists(this.directory))) return false;
    const dir = this.entryDir(entryId);
    let info: Stats | null;
    try {
      info = await this.lstat(dir);
    } catch {
      return false;
    }
    if (!info || !info.isDirectory()) return false;
    let files: string[];
    try {
      files = await filesInTree(dir);
    } catch (error) {
      console.error(`[trash] could not enumerate entry "${entryId}"; kept`, error);
      return false;
    }
    const manifest = this.manifestPath(entryId);
    if (files.some((file) => file !== manifest)) return false;
    await rm(dir, { recursive: true, force: true });
    return true;
  }
}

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
    manifest = parseManifest(JSON.parse(raw), vault);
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
