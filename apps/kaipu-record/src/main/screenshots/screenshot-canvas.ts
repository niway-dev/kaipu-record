import { mkdir, readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import {
  CANVAS_ASSET_ID_PATTERN,
  type CanvasReadResult,
  type CanvasSavePayload,
} from "@shared/types/screenshot-canvas";
import { isPlainItemId, type LibraryVault } from "../library/library-vault";

/** Largest canvas document main stores or returns (5 MB of JSON text). */
export const CANVAS_DOC_MAX_BYTES = 5 * 1024 * 1024;

function isValidPayload(canvas: CanvasSavePayload): boolean {
  if (typeof canvas?.docJson !== "string") return false;
  if (Buffer.byteLength(canvas.docJson, "utf-8") > CANVAS_DOC_MAX_BYTES) return false;
  if (!Array.isArray(canvas.assets)) return false;
  const seen = new Set<string>();
  for (const asset of canvas.assets) {
    if (typeof asset?.assetId !== "string" || !CANVAS_ASSET_ID_PATTERN.test(asset.assetId)) {
      return false;
    }
    if (seen.has(asset.assetId)) return false;
    seen.add(asset.assetId);
  }
  return true;
}

/**
 * Best-effort removal of `<id>.canvas.json` and `<id>.assets/`, so a reopen uses the flat PNG.
 * Either removal alone is enough for that: without its assets a document reads as null.
 * Both failing leaves the older document loadable, so a failure is logged, never thrown
 * (a canvas failure never fails the save).
 */
export async function clearCanvas(vault: LibraryVault, id: string): Promise<void> {
  const paths = vault.companionPaths(id);
  const results = await Promise.allSettled([
    rm(paths.canvasDoc, { force: true }),
    rm(paths.assetsDir, { recursive: true, force: true }),
  ]);
  for (const r of results) {
    if (r.status === "rejected") console.warn("[screenshot-canvas] clearing failed:", r.reason);
  }
}

/**
 * Stores the canvas document beside a saved screenshot. Called after the PNG write: the PNG is
 * the save, so a failure here never throws. Assets go first, superseded assets are deleted
 * (they may hold unredacted pixels), and the document is written last: a reader that finds it
 * finds every asset it names. On any failure the document and the whole assets directory are
 * removed, so a reopen falls back to the flat PNG, which is current, and no superseded asset
 * outlives the failed write.
 */
export async function writeCanvas(
  vault: LibraryVault,
  id: string,
  canvas: CanvasSavePayload,
): Promise<void> {
  try {
    if (!isValidPayload(canvas)) {
      console.warn(`screenshot canvas: invalid payload for ${id}; keeping the flat PNG only`);
      await clearCanvas(vault, id);
      return;
    }
    const paths = vault.companionPaths(id);
    await mkdir(paths.assetsDir, { recursive: true });
    const keep = new Set<string>();
    for (const { assetId, png } of canvas.assets) {
      const file = `${assetId}.png`;
      await vault.writeAtomic(join(paths.assetsDir, file), Buffer.from(png));
      keep.add(file);
    }
    for (const name of await readdir(paths.assetsDir)) {
      if (!keep.has(name)) await rm(join(paths.assetsDir, name), { recursive: true, force: true });
    }
    await vault.writeAtomic(paths.canvasDoc, canvas.docJson);
  } catch (error) {
    console.warn(`screenshot canvas: could not store the document for ${id}`, error);
    // Remove the assets too, not only the document: the old ones may hold unredacted pixels
    // that the PNG just written no longer shows, and a document alone would not protect them.
    await clearCanvas(vault, id);
  }
}

/** The image asset ids a document names, or null when it is not a document or an id is invalid. */
function imageAssetIds(docJson: string): string[] | null {
  let doc: unknown;
  try {
    doc = JSON.parse(docJson);
  } catch {
    return null;
  }
  const items = (doc as { items?: unknown } | null)?.items;
  if (!Array.isArray(items)) return null;
  const ids = new Set<string>();
  for (const item of items) {
    if ((item as { kind?: unknown } | null)?.kind !== "image") continue;
    const assetId = (item as { assetId?: unknown }).assetId;
    if (typeof assetId !== "string" || !CANVAS_ASSET_ID_PATTERN.test(assetId)) return null;
    ids.add(assetId);
  }
  return [...ids];
}

const toArrayBuffer = (buf: Buffer): ArrayBuffer =>
  buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;

/**
 * How much newer the flat PNG may be than the document before the document counts as
 * superseded. A canvas save writes the PNG first and the document after it, so the document
 * is never older than its own PNG by more than the write itself; this slack covers coarse
 * file-system timestamps (FAT keeps two seconds) and a synced folder's rounding.
 */
export const CANVAS_FRESHNESS_TOLERANCE_MS = 2000;

/**
 * True when the flat PNG was written clearly after the document: a classic editor (a
 * platform or a pinned flag without the canvas) overwrote the shot and burned its edit or
 * redaction in, without knowing the document. Restoring the document would bring back the
 * layers and the unredacted base asset, undoing that edit. A flat PNG that cannot be
 * stat'ed counts as not superseded, so a transient error never discards a document.
 */
async function isSupersededByFlatImage(
  vault: LibraryVault,
  id: string,
  docMtimeMs: number,
): Promise<boolean> {
  try {
    const flat = await stat(await vault.filePath(id));
    return flat.mtimeMs > docMtimeMs + CANVAS_FRESHNESS_TOLERANCE_MS;
  } catch {
    return false;
  }
}

/**
 * The stored document and its assets, or null for anything missing, oversized, corrupt or
 * superseded by a newer flat PNG.
 * Any other read error (permissions, I/O, an offloaded file in a synced workspace) rejects
 * instead, so the renderer can record it before it falls back to the flat PNG.
 */
export async function readCanvas(
  vault: LibraryVault,
  id: string,
): Promise<CanvasReadResult | null> {
  // The id comes from the renderer: never a path out of the vault's metadata folder.
  if (typeof id !== "string" || !isPlainItemId(id)) return null;
  try {
    const paths = vault.companionPaths(id);
    const info = await stat(paths.canvasDoc);
    if (!info.isFile() || info.size > CANVAS_DOC_MAX_BYTES) return null;
    if (await isSupersededByFlatImage(vault, id, info.mtimeMs)) return null;
    // Whole-file reads of a synced workspace refuse an offloaded companion (`EvictedFileError`,
    // code "EVICTED"): reading it would download it, and nothing here can be cancelled. Spec
    // AC13 lets the canvas document and assets download on first use, but only through the
    // explicit, killable download of layer 4; until then the editor falls back to the flat PNG.
    const docJson = (await vault.readLocalFile(paths.canvasDoc)).toString("utf-8");
    const ids = imageAssetIds(docJson);
    if (ids === null) return null;
    const assets: Record<string, ArrayBuffer> = {};
    for (const assetId of ids) {
      assets[assetId] = toArrayBuffer(
        await vault.readLocalFile(join(paths.assetsDir, `${assetId}.png`)),
      );
    }
    return { docJson, assets };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return null;
    console.warn("[screenshot-canvas] reading the canvas document failed:", error);
    // Only the code crosses to the renderer (and its error report): the message names
    // absolute vault paths, which hold the user's name.
    throw Object.assign(new Error(`canvas document read failed: ${code ?? "unknown"}`), { code });
  }
}

/**
 * Whether a document is stored beside the shot, and when it was last written. `readCanvas`
 * answers null for a missing document and for an unusable one alike; the editor asks this
 * after a null to tell "a plain screenshot" from "a document that could not be read", and
 * after a load for the saved time. Null only for a missing document; any other stat error
 * (permissions, I/O) rejects with its code, so the renderer reads it as unknown, not absent.
 */
export async function statCanvas(
  vault: LibraryVault,
  id: string,
): Promise<{ savedAt: number } | null> {
  if (typeof id !== "string" || !isPlainItemId(id)) return null;
  try {
    const info = await stat(vault.companionPaths(id).canvasDoc);
    if (!info.isFile()) return null;
    // A superseded document reads as absent, like `readCanvas`: the editor must open the
    // flat PNG as a plain shot, not warn about a document that is merely out of date.
    if (await isSupersededByFlatImage(vault, id, info.mtimeMs)) return null;
    return { savedAt: Math.round(info.mtimeMs) };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return null;
    console.warn("[screenshot-canvas] checking the canvas document failed:", error);
    // Only the code crosses to the renderer: the message names absolute vault paths.
    throw Object.assign(new Error(`canvas document stat failed: ${code ?? "unknown"}`), { code });
  }
}
