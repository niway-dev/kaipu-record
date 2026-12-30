/** Kaipu's Trash contract, pure for the preload bundle. */

/** Days a `trash` entry stays before `purgeExpired` deletes it. */
export const TRASH_RETENTION_DAYS = 30;
export const TRASH_RETENTION_MS = TRASH_RETENTION_DAYS * 24 * 60 * 60 * 1000;

const TRASH_ENTRY_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A Trash entry id is a bare UUID; every IPC entry point validates it in main. */
export function isTrashEntryId(value: unknown): value is string {
  return typeof value === "string" && TRASH_ENTRY_UUID.test(value);
}

/** `trash`: kept 30 days. `immediate-delete`: deleted as soon as the crash-safe move finishes. */
export type TrashKind = "trash" | "immediate-delete";

/** Why one item was left in the Library by a Trash request. */
export type TrashSkipReason =
  | "evicted"
  | "shared-companions"
  | "open-in-editor"
  | "exporting"
  | "recording"
  | "dragging"
  | "uploading"
  | "used-by-project"
  | "not-found"
  | "foreign-workspace"
  | "failed";

/** One item a caller asks to move to the Trash (or delete permanently). */
export interface TrashItemRef {
  /** The id the caller last saw; resolved to the live id by `assetId` under the locks. */
  id: string;
  /** Stable identity; survives renames. */
  assetId: string;
  /** Optional: the workspace the item was listed from. A mismatch is skipped as foreign-workspace. */
  workspaceId?: string;
}

export interface TrashItemOutcome {
  /** The live id when resolved, else the caller's id. */
  id: string;
  assetId: string;
  ok: boolean;
  /** The UUID of the Trash entry the move used (for an immediate delete, it is gone after success). */
  entryId?: string;
  /** Set only when `ok` is false: why the item stayed in the Library. */
  reason?: TrashSkipReason;
}

/** The cloud copy linked to a Trash entry (features/library-trash, D7). */
export interface TrashCloudRef {
  /** Account that owns the cloud copy; only that signed-in account may delete it. */
  userId: string;
  /** The local files are gone and the server delete is still awaited. */
  deletePending: boolean;
}

/** One row of the Trash listing. Only `state: "trashed"` entries of kind `trash` are listed. */
export interface TrashEntry {
  entryId: string;
  assetId: string;
  /** The original stem; a restore returns to it when it is still free. */
  originalId: string;
  title: string;
  mediaKind: "recording" | "screenshot" | "gif";
  /** Total bytes of the item's media and companions at trash time. */
  bytes: number;
  trashedAt: number;
  /** Epoch ms when `purgeExpired` deletes this entry (`trashedAt` + 30 days). */
  expiresAt: number;
  /** True when the item also has a cloud copy that will be deleted at purge or Delete now. */
  hasCloudCopy?: boolean;
  /** Its cloud copy belongs to another account or server, so this session leaves it there. */
  cloudElsewhere?: boolean;
}

export type TrashRestoreReason = "not-found" | "already-live" | "evicted" | "failed";

export interface TrashRestoreOutcome {
  entryId: string;
  ok: boolean;
  /** The live id after restoring (the original stem unless it was taken). */
  id?: string;
  assetId?: string;
  /** True when the original stem was taken and a free ` (2)`-style stem was used instead. */
  renamed?: boolean;
  reason?: TrashRestoreReason;
}

export type TrashDeleteResult = { ok: true } | { ok: false; reason: "not-found" | "unreadable" };

export interface TrashEmptyResult {
  deleted: number;
  /** Entries left alone: unreadable manifests and entries not listed as trash. */
  skipped: number;
}
