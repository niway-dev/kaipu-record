/**
 * The one way bytes are put at a vault media path (NIW2-561, features/library-file-names "Placing a
 * file").
 *
 * Finder, a sync tool or another process can create a file at any path at any time; nothing
 * the app holds stops them. So no placement here ever replaces a file at its destination,
 * whenever that file arrived, except `replaceConfirmed`, which the save dialog's "Replace"
 * answer authorizes. A name is removed only while it still holds a file whose identity
 * (device + inode, read as bigints) this operation captured from its own handle or link —
 * never on an identity merely observed at a path, and never when the path cannot be read.
 *
 * Threat model (features/library-file-names): no data loss against our own concurrency, a crash at
 * any point, an I/O error at any call, or a file that is at the destination before the no-replace
 * step. Node has no rename-without-replace nor unlink-by-handle, so an external process that swaps
 * a path in the instant between our identity check and the `unlink` that follows it is not covered;
 * everywhere else, uncertain ownership keeps the bytes.
 */
import { createHash, randomUUID, type Hash } from "node:crypto";
import type { BigIntStats } from "node:fs";
import { link, lstat, open, readFile, rename, unlink } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { atomicWriteFile, isSyncedPath, syncDir, volumeStagingDir } from "./atomic-write";

/** "taken": a file already exists at the destination; nothing was replaced or moved. */
export type Placement = "placed" | "taken";

/** What happens when the bytes are placed but the source cannot be removed. */
export type StuckSource =
  /** Set the source aside (or mark it placed) and report the placement: for staging files. */
  | "set-aside"
  /** Undo the placement and fail with the removal error: for a vault file being renamed. */
  | "rollback";

/** Which file a name holds: device + inode as bigints (Windows file ids overflow a double). */
export interface FileIdentity {
  dev: bigint;
  ino: bigint;
}

/** The file a placement created at its destination, and its size. */
export interface PlacedFile extends FileIdentity {
  size: bigint;
}

/**
 * What a source file looked like when its bytes were read for a copy (inode, size, mtime): the
 * source may be deleted only while it still looks exactly like this.
 */
interface SourceStamp {
  ino: bigint;
  size: bigint;
  mtimeNs: bigint;
}

function stampOf(stats: BigIntStats): SourceStamp {
  return { ino: stats.ino, size: stats.size, mtimeNs: stats.mtimeNs };
}

function sameStamp(a: SourceStamp, b: SourceStamp): boolean {
  return a.ino === b.ino && a.size === b.size && a.mtimeNs === b.mtimeNs;
}

/** sha256 of a whole file, read in chunks (never held in memory). */
async function hashFile(path: string): Promise<string> {
  const handle = await open(path, "r");
  try {
    const hash = createHash("sha256");
    const buffer = Buffer.allocUnsafe(COPY_CHUNK);
    for (let position = 0; ; ) {
      const { bytesRead } = await handle.read(buffer, 0, COPY_CHUNK, position);
      if (bytesRead === 0) break;
      hash.update(buffer.subarray(0, bytesRead));
      position += bytesRead;
    }
    return hash.digest("hex");
  } finally {
    await handle.close().catch(() => {});
  }
}

/** `link` errors that mean "this volume (or pair of volumes) has no hard links": copy instead. */
const NO_HARD_LINK = new Set(["EPERM", "ENOTSUP", "EOPNOTSUPP", "ENOSYS", "EXDEV", "EMLINK"]);

const COPY_CHUNK = 1 << 20;

/** Suffix a placed source gets when it cannot be removed: the stranded sweep's pattern skips it. */
export const PLACED_SUFFIX = ".placed";
/** `<source>.placed.json`: written when a placed source can be neither removed nor renamed. */
export const PLACED_MARKER_SUFFIX = ".placed.json";

export interface PlacementMarker {
  version: 1;
  /** Absolute path the source's bytes were placed at. */
  destination: string;
  /** Size of the placed file, in bytes. */
  size: number;
}

/** An EEXIST error for a caller that reports "taken" as a failure. */
export function takenError(path: string): NodeJS.ErrnoException {
  return Object.assign(new Error(`"${path}" already exists`), { code: "EEXIST", path });
}

function vanishedError(path: string): NodeJS.ErrnoException {
  return Object.assign(new Error(`"${path}" vanished right after placing`), { code: "EIO" });
}

/** A placement found a file at its destination (it never replaces one). */
export function isFileExists(error: unknown): boolean {
  return codeOf(error) === "EEXIST";
}

function codeOf(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | null)?.code;
}

export function sameFile(a: FileIdentity, b: FileIdentity): boolean {
  return a.dev === b.dev && a.ino === b.ino;
}

function identityOf(stats: BigIntStats): PlacedFile {
  return { dev: stats.dev, ino: stats.ino, size: stats.size };
}

/** The identity `path` holds now, or null when nothing is there. Other errors propagate. */
export async function identityAt(path: string): Promise<PlacedFile | null> {
  try {
    return identityOf(await lstat(path, { bigint: true }));
  } catch (error) {
    if (codeOf(error) === "ENOENT") return null;
    throw error;
  }
}

/**
 * Unlink `path` only while it still holds `identity`, a file this operation created or owns.
 * Best effort: an unreadable path or another file there is left alone. Resolves whether it
 * was removed.
 */
export async function removeIfSame(path: string, identity: FileIdentity): Promise<boolean> {
  try {
    const now = await identityAt(path);
    if (!now || !sameFile(now, identity)) return false;
    await unlink(path);
    return true;
  } catch {
    return false; // left in place: never guess
  }
}

/**
 * sha256 of `path`, or null when the file is not the very one `seen` described, unchanged, once
 * the hash is done. The hash of a large file takes seconds: the provider may have delivered
 * another file under the name, or rewritten this one in place (which keeps the inode), so a
 * digest is only worth deleting by when it comes with this second look.
 */
async function hashStill(path: string, seen: BigIntStats): Promise<string | null> {
  const digest = await hashFile(path);
  const after = await lstat(path, { bigint: true });
  if (!sameFile(identityOf(after), identityOf(seen)) || !sameStamp(stampOf(after), stampOf(seen))) {
    return null;
  }
  return digest;
}

/**
 * Take back a copy this operation placed at `path`, once it is known to hold `digest` (what was
 * read from the source). By identity first; and when the name now holds another file, by
 * content: a provider can give the placed file a new inode right after the rename, and the
 * stale copy must not stay under its final name for the provider to upload. Another file's
 * bytes (a stranger, or the user) never match the digest, so it is left alone; so is a name
 * that cannot be read. Best effort, like {@link removeIfSame}.
 */
async function takeBackCopy(path: string, copied: FileIdentity, digest: string): Promise<boolean> {
  if (await removeIfSame(path, copied)) return true;
  try {
    const seen = await lstat(path, { bigint: true });
    if (sameFile(identityOf(seen), copied)) return false;
    if ((await hashStill(path, seen)) !== digest) return false;
    await unlink(path);
    return true;
  } catch {
    return false; // left in place: never guess
  }
}

/** A unique sibling name for a temporary file next to `path` (hidden, not a known extension). */
export function siblingTemp(path: string, tag: string): string {
  return join(dirname(path), `.${basename(path)}.${tag}-${randomUUID().slice(0, 8)}`);
}

function notTheFile(path: string): NodeJS.ErrnoException {
  return Object.assign(new Error(`"${path}" is no longer the file being placed`), {
    code: "ESTALE",
    path,
  });
}

/**
 * Put a second name `to` on the file open as `source` (identity `sourceId`, read at `from`),
 * never replacing a file at `to`; `from` stays. A hard link where the volume has them; else an
 * exclusive-create copy, flushed to disk. Resolves the file created at `to`, or "taken".
 */
async function duplicateAt(
  source: FileHandle,
  sourceId: PlacedFile,
  from: string,
  to: string,
): Promise<PlacedFile | "taken"> {
  try {
    await link(from, to);
    return sourceId; // a link names the very file the handle holds (verified by the caller)
  } catch (error) {
    const code = codeOf(error);
    if (code === "EEXIST") return "taken";
    if (!code || !NO_HARD_LINK.has(code)) throw error;
  }
  return copyFromHandle(source, to);
}

/**
 * Copy `from` into a file this call creates with `wx` (EEXIST → "taken"). Every byte read is
 * written: a short write is continued, a write that makes no progress fails. Flushed and closed
 * before it counts. Any failure removes the created file (only while it is still that file,
 * known from its own handle) and keeps `from`.
 */
export async function copyExclusive(from: string, to: string): Promise<PlacedFile | "taken"> {
  const source = await open(from, "r");
  try {
    return await copyFromHandle(source, to);
  } finally {
    await source.close().catch(() => {});
  }
}

async function copyFromHandle(
  source: FileHandle,
  to: string,
  hash?: Hash,
): Promise<PlacedFile | "taken"> {
  let target: FileHandle;
  try {
    target = await open(to, "wx");
  } catch (error) {
    if (codeOf(error) === "EEXIST") return "taken";
    throw error;
  }
  let created: FileIdentity | null = null;
  let closed = false;
  try {
    created = identityOf(await target.stat({ bigint: true }));
    const buffer = Buffer.allocUnsafe(COPY_CHUNK);
    let position = 0;
    for (;;) {
      const { bytesRead } = await source.read(buffer, 0, COPY_CHUNK, position);
      if (bytesRead === 0) break;
      hash?.update(buffer.subarray(0, bytesRead));
      let written = 0;
      while (written < bytesRead) {
        const { bytesWritten } = await target.write(
          buffer,
          written,
          bytesRead - written,
          position + written,
        );
        if (!(bytesWritten > 0)) {
          throw Object.assign(new Error(`No progress writing "${to}"`), { code: "EIO" });
        }
        written += bytesWritten;
      }
      position += bytesRead;
    }
    await target.sync();
    const copied = identityOf(await target.stat({ bigint: true })); // plus the final size
    await target.close(); // a failed close may have lost bytes: the copy does not count
    closed = true;
    return copied;
  } catch (error) {
    if (!closed) {
      // The handle still names the file this call created, even when the first stat failed.
      created ??= await target
        .stat({ bigint: true })
        .then(identityOf)
        .catch(() => null);
      await target.close().catch(() => {});
    }
    if (created) await removeIfSame(to, created);
    else console.error(`could not identify the partial copy at "${to}"; left in place`);
    throw error;
  }
}

/** What `placeByRename` goes through that a test replaces (a rename the volumes refuse). */
export interface PlaceDeps {
  /** The rename that moves a file into place; a test makes it throw EXDEV. */
  rename?: typeof rename;
  /** Whether a path is inside a synced folder; defaults to the app's detection. */
  isSynced?: (path: string) => boolean;
  /** The provider root that holds a path, or null when unknown; defaults to the app's path rule. */
  syncRoot?: (path: string) => string | null;
}

export interface PlaceOptions {
  stuck?: StuckSource;
  /** The file `from` must hold; any other file there fails the placement (ESTALE), untouched. */
  expect?: FileIdentity;
  deps?: PlaceDeps;
  /**
   * The destination is in a synced folder the app's detection does not know (a folder the user
   * picked in a save dialog, found synced through its xattr): the copy across volumes is staged
   * like one into a synced workspace, or fails with EXDEV, never written under its final name.
   */
  intoSynced?: boolean;
}

/**
 * Atomically put `from` at `to` only if nothing is at `to`; never replace. Resolves "taken"
 * (nothing changed) when a file is there, however it arrived. Once the bytes are at `to` and
 * its folder is flushed, the source is removed — only while it is still the file placed; when
 * that fails, `stuck` decides (see `StuckSource`).
 */
export async function placeNoReplace(
  from: string,
  to: string,
  options: PlaceOptions = {},
): Promise<Placement> {
  return (await placeNew(from, to, options)) === "taken" ? "taken" : "placed";
}

/** `placeNoReplace`, resolving the identity of the file it created at `to`. */
export async function placeNew(
  from: string,
  to: string,
  options: PlaceOptions = {},
): Promise<PlacedFile | "taken"> {
  const source = await open(from, "r");
  let sourceId: PlacedFile;
  let placed: PlacedFile | "taken";
  try {
    sourceId = identityOf(await source.stat({ bigint: true }));
    if (options.expect && !sameFile(sourceId, options.expect)) throw notTheFile(from);
    placed = await duplicateAt(source, sourceId, from, to);
  } finally {
    await source.close().catch(() => {});
  }
  if (placed === "taken") return "taken";

  // The destination must still hold what this call created before the source may go. Another
  // file there means a stranger replaced it: that is theirs, and the source keeps the bytes.
  let atDestination: PlacedFile | null;
  try {
    atDestination = await identityAt(to);
  } catch (error) {
    // Undone only by this call's own identity: a name still unreadable is left alone.
    await removeIfSame(to, placed);
    throw error;
  }
  if (!atDestination || !sameFile(atDestination, placed)) {
    console.error(`"${to}" was replaced right after placing; the source keeps the bytes`);
    return "taken";
  }

  let removal: SourceRemoval;
  try {
    await syncDir(dirname(to));
    removal = await removeSource(from, sourceId);
  } catch (error) {
    if (options.stuck === "rollback") {
      await removeIfSame(to, placed);
      throw error;
    }
    await setAside(from, sourceId, to, placed.size);
    return placed;
  }
  if (removal === "unknown" && options.stuck === "rollback") {
    // A link is undone (the file keeps its source name); a copy is the only sure copy of the
    // bytes while the source cannot be read, so both stay. Either way the caller sees it.
    if (sameFile(placed, sourceId)) await removeIfSame(to, placed);
    throw Object.assign(new Error(`Could not check "${from}" before removing it`), {
      code: "EIO",
      path: from,
    });
  }
  if (removal === "unknown") {
    // Staging mode: a source we could not check keeps a name the stranded sweep matches. Set it
    // aside (or mark it placed) so a later sweep cannot recover the same take a second time.
    await setAside(from, sourceId, to, placed.size);
    return placed;
  }
  if (removal === "removed") await syncDir(dirname(from)).catch(() => {});
  return placed;
}

/** Whether anything is at `path`; an unreadable name propagates (never guess it is free). */
async function isOccupied(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if (codeOf(error) === "ENOENT") return false;
    throw error;
  }
}

/**
 * Synced folders (spec, decision 15): put `from` at `to` with a plain `rename`, never a hard
 * link. A hard link to a file inside a Google Drive folder renames the cloud item to the other
 * name, and one between the folder and userData leaves the item unsynced (the 2026-10-30
 * spike), so a placement into or out of a synced workspace must not create a second name.
 * `rename` into Drive is atomic and the file uploads (same spike).
 *
 * The no-replace check is a `lstat` before the rename, and it is not atomic: Node exposes no
 * rename-without-replace (Linux `renameat2` and macOS `renamex_np` with `RENAME_EXCL` both need
 * native code), so a file the provider creates at `to` between the two calls is replaced. The
 * window is the instant between them, and the caller must have reserved the name first: a
 * rename writes the new stem's sidecar before it moves the media, a move or an import reserves
 * the stem (a stub sidecar holds it), and a staged write picks a stem it just found free.
 * A rename refused across devices falls back to a copy, then removes the source. Into a synced
 * folder that copy is staged on the destination's volume outside the synced root and renamed in
 * (`copyAcrossDevices`): the provider never sees a half-written file under any name.
 */
export async function placeByRename(
  from: string,
  to: string,
  options: PlaceOptions = {},
): Promise<PlacedFile | "taken"> {
  // Read BEFORE the rename: a rename moves what is at `from`, so this is the file placed. Reading
  // `to` afterwards would turn a name that is gone a moment later (a provider, the user) into a
  // failure for a rename that happened, and the caller would roll back a finished placement.
  const before = await identityAt(from);
  if (options.expect) {
    // The same check `placeNew` makes on its handle, read at the name: a rename moves what is there.
    if (!before || !sameFile(before, options.expect)) throw notTheFile(from);
  }
  if (await isOccupied(to)) return "taken";
  try {
    await (options.deps?.rename ?? rename)(from, to);
  } catch (error) {
    if (codeOf(error) !== "EXDEV") throw error;
    return copyAcrossDevices(from, to, options);
  }
  await syncDir(dirname(to)).catch(() => {});
  // Nothing at `from` means the rename itself would have failed (ENOENT): not reachable here
  // except through an injected rename, which never lands without a source.
  return before ?? (await identityAt(to)) ?? Promise.reject(vanishedError(to));
}

/**
 * `placeByRename`'s fallback when the volumes differ: a copy, then the source goes the way
 * `placeNew` sends a staging file: removed only while its name still holds the file that was
 * copied (identity read from the handle the copy read), else set aside or marked placed, so the
 * stranded sweep cannot recover the same take a second time.
 *
 * Where the destination is in a synced folder the copy is never written under a name the provider
 * can see: it goes to `volumeStagingDir` (hidden, on the destination's volume, provably outside
 * the provider's root) and is renamed into place once whole. When no such folder exists, an
 * unknown provider root included, the placement fails with EXDEV before a byte is written: the
 * source stays and nothing partial is placed. A destination
 * the detection does not call synced keeps the exclusive copy straight into it.
 */
async function copyAcrossDevices(
  from: string,
  to: string,
  options: PlaceOptions,
): Promise<PlacedFile | "taken"> {
  const isSynced = options.deps?.isSynced ?? isSyncedPath;
  let stageDir: string | null = null;
  if (options.intoSynced === true || isSynced(to)) {
    stageDir = await volumeStagingDir(to, {
      isSynced,
      syncRoot: options.deps?.syncRoot,
      assumeSynced: options.intoSynced,
    });
    if (stageDir === null) {
      throw Object.assign(
        new Error(
          `"${to}" is in a synced folder on another volume and no folder outside it on that volume can stage the copy; "${from}" is kept`,
        ),
        { code: "EXDEV", path: from },
      );
    }
  }
  const staged =
    stageDir === null ? null : join(stageDir, `${basename(to)}.${randomUUID().slice(0, 8)}.part`);
  const source = await open(from, "r");
  let sourceId: PlacedFile;
  let copied: PlacedFile | "taken";
  // The source's content as it was read for the copy, and what the file looked like then.
  const sourceHash = createHash("sha256");
  let stampBefore: SourceStamp;
  let stampAfter: SourceStamp;
  try {
    const first = await source.stat({ bigint: true });
    sourceId = identityOf(first);
    stampBefore = stampOf(first);
    if (options.expect && !sameFile(sourceId, options.expect)) throw notTheFile(from);
    copied = await copyFromHandle(source, staged ?? to, sourceHash);
    stampAfter = stampOf(await source.stat({ bigint: true }));
  } finally {
    await source.close().catch(() => {});
  }
  if (copied === "taken") return "taken";
  if (staged !== null) {
    // The staged copy is whole: one same-volume rename puts it under its final name.
    try {
      if (await isOccupied(to)) {
        await removeIfSame(staged, copied);
        return "taken";
      }
      await (options.deps?.rename ?? rename)(staged, to);
    } catch (error) {
      await removeIfSame(staged, copied);
      throw error;
    }
  }
  await syncDir(dirname(to)).catch(() => {});
  // The copy sits under its final name in a folder a provider writes into. The source may go
  // only if `to` still holds exactly the bytes that were read from it: compared by content, not by
  // inode, because a provider may give the file a new inode right after the rename and a stranger
  // (or the user) may rewrite it in place. Anything else keeps the source.
  const digest = sourceHash.digest("hex");
  // Cost, on purpose: after the copy this reads `to` once and, in `removeSource`, the source once
  // more, so a multi-GB take is read about three times in all (the copy's own read included).
  // Both reads are the proof before a delete; a stamp cannot stand in for either.
  try {
    if ((await identityAt(to)) === null) {
      console.error(`"${to}" vanished right after copying; the source keeps the bytes`);
      return "taken";
    }
    if ((await hashFile(to)) !== digest) {
      console.error(`"${to}" holds other bytes right after copying; the source keeps the bytes`);
      return "taken";
    }
  } catch (error) {
    await removeIfSame(to, copied); // a name still unreadable is left alone
    throw error;
  }
  // The source must also be untouched since it was read: an edit in place during or after the
  // copy is not in `to`, so deleting the source would lose it.
  const unchangedSince = sameStamp(stampBefore, stampAfter) ? stampBefore : null;
  let removal: SourceRemoval;
  try {
    // The stamp is a cheap first check; the digest of what was copied is the proof, taken again
    // from the file immediately before it is deleted (an in-place rewrite can keep the size,
    // mtime and inode).
    removal = unchangedSince
      ? await removeSource(from, sourceId, unchangedSince, digest)
      : "changed";
  } catch (error) {
    if (options.stuck !== "rollback") {
      await setAside(from, sourceId, to, copied.size);
      return copied;
    }
    await takeBackCopy(to, copied, digest); // a rename that must be undone leaves the take in one place
    throw error;
  }
  if (removal === "changed") {
    // The source is not what was copied: `to` holds a stale copy, and the source holds the newer
    // bytes under its own name. The copy is taken back (it is ours and was verified) and the
    // source stays where it was: nothing is reported as placed, and nothing is set aside.
    await takeBackCopy(to, copied, digest);
    throw Object.assign(
      new Error(`"${from}" changed while it was being copied; it is kept where it was`),
      { code: "EIO", path: from },
    );
  }
  if (removal === "unknown") {
    if (options.stuck === "rollback") {
      // The copy is the only sure copy of the bytes while the source cannot be verified: both stay.
      throw Object.assign(
        new Error(`Could not verify "${from}" against its copy before removing it; both are kept`),
        { code: "EIO", path: from },
      );
    }
    await setAside(from, sourceId, to, copied.size);
  } else if (removal === "removed") await syncDir(dirname(from)).catch(() => {});
  return copied;
}

/**
 * "kept": another file holds the source's name; "unknown": the name could not be read;
 * "changed": the source is not what was copied (its stamp or its bytes moved).
 */
type SourceRemoval = "removed" | "kept" | "unknown" | "changed";

/**
 * Remove the placed source, only while its name still holds `identity` (captured from the
 * source's own handle) and, when `unchangedSince` is given, still looks the way it did when its
 * bytes were read (size, mtime, inode). When `digest` is given, the current bytes are hashed
 * right before the delete and must equal it: the stamp is trusted for nothing. A different file
 * there, a changed one, or a name that cannot be read, is kept and logged. Retries a failed
 * unlink once; a second failure propagates.
 */
async function removeSource(
  path: string,
  identity: FileIdentity,
  unchangedSince?: SourceStamp,
  digest?: string,
): Promise<SourceRemoval> {
  for (let attempt = 0; ; attempt += 1) {
    let now: FileIdentity | null;
    try {
      now = await identityAt(path);
    } catch (error) {
      console.error(`could not check the placed source "${path}"; kept`, error);
      return "unknown";
    }
    if (now === null) return "removed";
    if (!sameFile(now, identity)) {
      console.error(`another file took the placed source's name "${path}"; kept`);
      return "kept";
    }
    // The stamp read just before the hash: the hash takes seconds, and the file must still be
    // this one, unchanged, when it is done.
    let seen: BigIntStats | null = null;
    if (unchangedSince || digest !== undefined) {
      try {
        // The same inode is not the same content: a write in place keeps it.
        seen = await lstat(path, { bigint: true });
      } catch (error) {
        console.error(`could not check the placed source "${path}"; kept`, error);
        return "unknown";
      }
      if (unchangedSince && !sameStamp(stampOf(seen), unchangedSince)) {
        console.error(`the placed source "${path}" changed since it was copied; kept`);
        return "changed";
      }
    }
    if (digest !== undefined && seen) {
      try {
        if ((await hashStill(path, seen)) !== digest) {
          console.error(
            `the placed source "${path}" holds other bytes than its copy, or changed while it was read; kept`,
          );
          return "changed";
        }
      } catch (error) {
        console.error(`could not check the placed source "${path}"; kept`, error);
        return "unknown";
      }
    }
    try {
      // Residual window (features/library-file-names): a swap between the check above and this call
      // is not seen.
      await unlink(path);
      return "removed";
    } catch (error) {
      if (codeOf(error) === "ENOENT") return "removed";
      if (attempt > 0) throw error;
    }
  }
}

/**
 * A placed source that cannot be removed would be swept up as a second recording. It is set
 * aside under a fresh name the sweep ignores — onto a placeholder this call created exclusively,
 * so no other file is replaced; failing that, a marker beside it (written atomically) records
 * where it was placed. Reported either way.
 */
async function setAside(
  from: string,
  identity: FileIdentity,
  to: string,
  size: bigint,
): Promise<void> {
  if (await renameAside(from, identity)) return;
  const marker: PlacementMarker = { version: 1, destination: to, size: Number(size) };
  try {
    await atomicWriteFile(`${from}${PLACED_MARKER_SUFFIX}`, JSON.stringify(marker));
    console.error(`could not remove the placed source "${from}"; marked as placed at "${to}"`);
  } catch (error) {
    console.error(`could not remove or mark the placed source "${from}"`, error);
  }
}

async function renameAside(from: string, identity: FileIdentity): Promise<boolean> {
  const aside = `${from}-${randomUUID().slice(0, 8)}${PLACED_SUFFIX}`;
  let placeholder: FileIdentity;
  try {
    const handle = await open(aside, "wx");
    try {
      placeholder = identityOf(await handle.stat({ bigint: true }));
    } finally {
      await handle.close().catch(() => {});
    }
  } catch {
    return false;
  }
  try {
    const now = await identityAt(from);
    if (now && sameFile(now, identity)) {
      await rename(from, aside); // onto this call's own empty placeholder, at a fresh name
      console.error(`could not remove the placed source; kept as "${aside}"`);
      return true;
    }
  } catch {
    // Fall through to the marker.
  }
  await removeIfSame(aside, placeholder);
  return false;
}

/** The marker `setAside` wrote for `source`, or null when there is none (or it is unreadable). */
export async function readPlacementMarker(source: string): Promise<PlacementMarker | null> {
  try {
    const value = JSON.parse(
      await readFile(`${source}${PLACED_MARKER_SUFFIX}`, "utf-8"),
    ) as PlacementMarker;
    if (
      value?.version === 1 &&
      typeof value.destination === "string" &&
      typeof value.size === "number"
    ) {
      return value;
    }
  } catch {
    // No marker.
  }
  return null;
}

/**
 * Rename a file to a name that differs from its own only by case or Unicode normalization.
 * On a case-insensitive volume both names are the same file, so neither a hard link nor an
 * exclusive create can target the new name directly: the file goes to a unique temporary
 * sibling, then to the new name, each step a `placeNoReplace` (link, or exclusive copy) with
 * rollback. A different file at `to` → "taken"; on a case-sensitive volume, where `to` is
 * simply free, this is one `placeNoReplace` with rollback.
 */
export async function renameCaseOnly(from: string, to: string): Promise<Placement> {
  const source = await identityAt(from);
  if (source === null) {
    throw Object.assign(new Error(`"${from}" does not exist`), { code: "ENOENT", path: from });
  }
  const existing = await identityAt(to);
  if (existing === null) return placeNoReplace(from, to, { stuck: "rollback" });
  if (!sameFile(existing, source)) return "taken";
  if (from === to) return "placed";

  const temp = siblingTemp(from, "case");
  const first = await placeNoReplace(from, temp, { stuck: "rollback", expect: source });
  if (first === "taken") return "taken";
  let second: Placement;
  try {
    second = await placeNoReplace(temp, to, { stuck: "rollback" });
  } catch (error) {
    await moveBack(temp, from);
    throw error;
  }
  if (second === "placed") return "placed";
  await moveBack(temp, from);
  return "taken";
}

/**
 * `renameCaseOnly` for a synced folder (spec, decision 15): the same two steps, each a plain
 * `rename`, never a hard link (a link inside a Google Drive folder renames the cloud item). The
 * file goes to a unique temporary sibling, then to the new name; a failed second step renames it
 * back. A different file at `to` → "taken"; where `to` is simply free, one `placeByRename`.
 */
export async function renameCaseOnlyByRename(from: string, to: string): Promise<Placement> {
  const source = await identityAt(from);
  if (source === null) {
    throw Object.assign(new Error(`"${from}" does not exist`), { code: "ENOENT", path: from });
  }
  const existing = await identityAt(to);
  if (existing === null) return (await placeByRename(from, to)) === "taken" ? "taken" : "placed";
  if (!sameFile(existing, source)) return "taken";
  if (from === to) return "placed";

  const temp = siblingTemp(from, "case");
  const first = await placeByRename(from, temp, { expect: source });
  if (first === "taken") return "taken";
  // A plain `rename` onto `to` would replace a different file that took the name while this one
  // was set aside. `placeByRename` never does: "taken" puts the file back and is reported.
  let second: Placement;
  try {
    second = (await placeByRename(temp, to)) === "taken" ? "taken" : "placed";
  } catch (error) {
    await moveBackByRename(temp, from);
    throw error;
  }
  if (second === "placed") return "placed";
  await moveBackByRename(temp, from);
  return "taken";
}

/** `moveBack` for a synced folder: the same rule (never replace, never remove), by rename. */
async function moveBackByRename(temp: string, from: string): Promise<void> {
  const back = await placeByRename(temp, from).catch(() => "failed" as const);
  if (back === "taken" || back === "failed") {
    console.error(`case-only rename: the file could not return to its name; it is at "${temp}"`);
    throw Object.assign(new Error(`The file could not return to its name; it is at "${temp}"`), {
      code: "EIO",
      path: temp,
    });
  }
}

/**
 * Second step failed: the file goes back to its old name. If even that fails (on a
 * case-insensitive volume a file that took the new name also holds the old one) it stays at
 * the temporary name, never removed, and the rename fails with an error naming it.
 */
async function moveBack(temp: string, from: string): Promise<void> {
  const back = await placeNoReplace(temp, from, { stuck: "rollback" }).catch(
    () => "failed" as const,
  );
  if (back !== "placed") {
    console.error(`case-only rename: the file could not return to its name; it is at "${temp}"`);
    throw Object.assign(new Error(`The file could not return to its name; it is at "${temp}"`), {
      code: "EIO",
      path: temp,
    });
  }
}

/**
 * A replacing move, for a destination the user confirmed replacing in the save dialog — the
 * only replacing placement. The bytes go into an exclusively created temporary sibling first
 * (linked, or copied and flushed), which then replaces `to` in one rename. A failure removes
 * only that temporary file: the existing destination and the source are untouched. The source
 * is removed once the destination holds the bytes and its folder is flushed. `byRename` (a
 * synced workspace's scratch file) moves it with a plain rename instead, never a hard link.
 * `intoSynced` says `to` is in a provider's folder the app's detection does not know: across
 * volumes the replacement is staged outside it or fails (`volumeStagingDir`).
 */
export async function replaceConfirmed(
  from: string,
  to: string,
  byRename = false,
  intoSynced = false,
): Promise<void> {
  // Replacing a file with itself (the dialog pointed at the take's own path) is a no-op: going
  // through a temporary sibling would leave the bytes under that hidden name.
  if (resolve(from) === resolve(to) || (await isSameFile(from, to))) return;
  if (byRename) {
    // `from` is a synced workspace's scratch file and `to` may sit in a provider folder: a hard
    // link between the two leaves the cloud item unsynced (features/synced-workspaces), so move it
    // with one rename, which also replaces `to` atomically. Across volumes the link below fails
    // with EXDEV too, so the copy that follows never links.
    try {
      await rename(from, to);
      await syncDir(dirname(to)).catch(() => {});
      await syncDir(dirname(from)).catch(() => {});
      return;
    } catch (error) {
      if (codeOf(error) !== "EXDEV") throw error;
    }
  }
  let temp = siblingTemp(to, "replace");
  if (byRename && (intoSynced || isSyncedPath(to))) {
    // Across volumes the temporary file must not sit beside `to`: the provider would upload it
    // half written. It is staged on the destination's volume provably outside the provider's
    // root instead, or the replacement fails and keeps the source (a folder found synced only
    // through its xattr has no known root).
    const stageDir = await volumeStagingDir(to, { assumeSynced: intoSynced });
    if (stageDir === null) {
      throw Object.assign(
        new Error(
          `"${to}" is in a synced folder on another volume and no folder outside it on that volume can stage the copy; "${from}" is kept`,
        ),
        { code: "EXDEV", path: from },
      );
    }
    temp = join(stageDir, `${basename(to)}.replace-${randomUUID().slice(0, 8)}`);
  }
  const source = await open(from, "r");
  let sourceId: PlacedFile;
  let placed: PlacedFile | "taken";
  // What the copy was read as: the source goes only if it still holds these bytes, and the
  // destination holds them too.
  const sourceHash = byRename ? createHash("sha256") : null;
  try {
    sourceId = identityOf(await source.stat({ bigint: true }));
    // A synced replacement never takes a hard link (see above): it is always a copy.
    placed = byRename
      ? await copyFromHandle(source, temp, sourceHash ?? undefined)
      : await duplicateAt(source, sourceId, from, temp);
  } finally {
    await source.close().catch(() => {});
  }
  if (placed === "taken") throw takenError(temp);
  try {
    await rename(temp, to);
  } catch (error) {
    await removeIfSame(temp, placed);
    throw error;
  }
  const digest = sourceHash?.digest("hex");
  let removal: SourceRemoval;
  try {
    await syncDir(dirname(to));
    // A copy is proven by content before the source goes (a hard link is the same file).
    if (digest !== undefined && (await hashFile(to)) !== digest) removal = "changed";
    else {
      removal = await removeSource(from, sourceId, undefined, digest);
      if (removal === "removed") await syncDir(dirname(from)).catch(() => {});
    }
  } catch {
    await setAside(from, sourceId, to, placed.size);
    return;
  }
  if (removal === "unknown") {
    // The take is already saved at `to`, and a source that could not be verified keeps a name
    // the stranded sweep matches: set it aside so a later sweep cannot recover it a second time.
    await setAside(from, sourceId, to, placed.size);
    return;
  }
  if (removal === "changed") {
    // The rename above already replaced `to`: it holds the bytes that were copied, which are
    // older than what `from` holds now. Say so; the old file at `to` is gone.
    throw Object.assign(
      new Error(
        `"${from}" and its copy at "${to}" differ; "${to}" was already replaced by that copy and "${from}" is kept where it was`,
      ),
      { code: "EIO", path: from },
    );
  }
}

/** Whether two paths name the same existing file (bigint dev+ino); false when either is unreadable. */
async function isSameFile(a: string, b: string): Promise<boolean> {
  try {
    const [x, y] = await Promise.all([lstat(a, { bigint: true }), lstat(b, { bigint: true })]);
    return x.dev === y.dev && x.ino === y.ino;
  } catch {
    return false;
  }
}
