import type { TagColor } from "@kaipu/domain/constants";

/**
 * Workspaces (features/workspaces): separate libraries, one active at a time. Types only, so the
 * preload bundle can import this file (see the `src/shared` rule in CLAUDE.md).
 */

/** What every item-scoped call is made under; main refuses a call whose stamp is not the active one. */
export interface WorkspaceStamp {
  workspaceId: string;
  /** Bumped by main in the last step of every switch. */
  generation: number;
}

/** Why a registered workspace cannot be used right now. */
export type WorkspaceUnavailableReason =
  /** The folder is gone: an unplugged drive or a deleted folder. */
  | "missing"
  /** `.kaipu/workspace/identity.json` exists but cannot be read or parsed. */
  | "unreadable"
  /** Another workspace's identity is in that folder. */
  | "different";

/**
 * The cloud provider that syncs a workspace folder (spec, Synced folders). Kaipu does not sync
 * to it: the folder is detected by path (and Google Drive's xattr) and labelled.
 */
export type SyncProvider = "google-drive" | "onedrive" | "icloud" | "cloud-provider";

/** Per-Mac metadata, stored outside workspaces entries for downgrade compatibility. */
export interface WorkspaceConnection {
  provider: SyncProvider;
  account: string;
  mountKind?: "file-provider" | "legacy" | "icloud";
  folder: string;
  labelProvider: SyncProvider;
  cloudFolderFeatures: boolean;
}

/** What locks the switcher (and the "Move to" menus). */
export type WorkspaceBusy = "recording" | "exporting" | "moving";

/** Why a switch did not happen. */
export type WorkspaceSwitchRefusal =
  /** A recording or an export is writing into the active workspace (the LOCKED state). */
  | "recording"
  | "exporting"
  /** Items are being moved to another workspace (features/moving-items-between-workspaces). */
  | "moving"
  /** The target is not connected. */
  | "unavailable"
  /** A window said no (Cancel on an unsaved editor) or did not answer in time. */
  | "cancelled"
  /** The id is not registered. */
  | "unknown"
  /** preferences.json could not be parsed: nothing is written until the next launch. */
  | "read-only";

export interface WorkspaceView {
  id: string;
  name: string;
  color: TagColor;
  /** One or two characters for the tile. */
  initials: string;
  path: string;
  /** The volume name for a folder under /Volumes, else null (this Mac's disk). */
  volume: string | null;
  state: "available" | "unavailable";
  reason?: WorkspaceUnavailableReason;
  /** Local item count, only for the active workspace (null when it was not listed). */
  itemCount: number | null;
  /**
   * The volume the folder is on (`stat.dev`), for an available workspace: a move between two
   * workspaces on the same one is instant, otherwise it copies. Null when not connected.
   */
  device: string | null;
  /** The provider whose synced folder holds this workspace, or null for a plain folder. */
  sync: SyncProvider | null;
  connection?: WorkspaceConnection;
  /**
   * "Show on my other machines" is on: a per-machine cache of the account directory's entry
   * (features/workspace-directory), kept so Settings can show the switch while signed out.
   */
  published?: true;
  /** The Kaipu user who published it; Settings shows the switch on only for that account. */
  publishedBy?: string;
}

/** `workspaces:list` (and the `workspaces:changed` broadcast). */
export interface WorkspacesState {
  activeId: string;
  generation: number;
  /** The one-time "New: workspaces" hint was dismissed (or a workspace was added). */
  hintDismissed: boolean;
  /** A recording, an export or a move is running: switching is locked. */
  busy: WorkspaceBusy | null;
  /** preferences.json did not parse: the app runs as before and changes nothing on disk. */
  readOnly: boolean;
  workspaces: WorkspaceView[];
}

export type WorkspaceSwitchResult = { ok: true } | { ok: false; reason: WorkspaceSwitchRefusal };

export type WorkspaceAddResult =
  | { ok: true; workspace: WorkspaceView }
  | { ok: false; reason: "cancelled" | "not-writable" | "read-only" };

/** Where "New workspace" would put its folder, and whether that folder can be used. */
export type LocationState =
  /** Nothing is there: Kaipu creates the folder. */
  | "free"
  /** An empty folder is already there: Kaipu uses it. */
  | "empty"
  /** Something is there (a file, or a folder with content): refused, nothing is touched. */
  | "not-empty"
  /** The folder next to the Default workspace cannot be reached (an unplugged drive). */
  | "parent-missing";

export interface LocationCheck {
  /** The full path of the folder to create, or null when it cannot be worked out. */
  path: string | null;
  state: LocationState;
}

export type WorkspaceCreateRefusal =
  | "read-only"
  | "invalid-name"
  | "invalid-color"
  | "name-taken"
  | "exists"
  | "parent-missing"
  | "not-writable";

/** `workspaces:create`: a new folder next to the Default workspace's, then a switch to it. */
export type WorkspaceCreateResult =
  | {
      ok: true;
      workspace: WorkspaceView;
      /** Creating switches like any other switch; a recording running refuses it. */
      switchResult: WorkspaceSwitchResult;
    }
  | { ok: false; reason: WorkspaceCreateRefusal };

export interface WorkspaceEditRequest {
  id: string;
  name?: string;
  color?: TagColor;
  cloudFolderFeatures?: boolean;
}

export type WorkspaceEditRefusal =
  | "read-only"
  | "unknown"
  | "invalid-request"
  | "invalid-name"
  | "invalid-color"
  | "name-taken"
  | "not-writable";

/** `workspaces:edit`: rename and/or recolor. */
export type WorkspaceEditResult =
  | {
      ok: true;
      workspace: WorkspaceView;
      /**
       * False for a workspace that is not connected: the change is in the registry and reaches
       * the folder's `identity.json` when it is reconnected.
       */
      savedToFolder: boolean;
    }
  | { ok: false; reason: WorkspaceEditRefusal };

/**
 * Why "Change folder…" (relocate) did not point a workspace at the picked folder. Relocating
 * never moves or copies files: it only says where the workspace now lives.
 */
export type WorkspaceRelocateRefusal =
  | "read-only"
  | "unknown"
  /** The user closed the folder picker, or a window answered Cancel to an unsaved editor. */
  | "cancelled"
  /** A recording or an export is writing into the active workspace (the LOCKED state). */
  | "recording"
  | "exporting"
  /** A group move is running (part 2): a folder cannot change under it. */
  | "moving"
  /** The picked path is not a folder. */
  | "not-a-folder"
  /** The folder's `identity.json` exists but cannot be read; it is never overwritten. */
  | "unreadable"
  /** Another workspace's identity is in that folder; `workspaceName` names it. */
  | "different"
  /** The folder is already registered as another workspace; `workspaceName` names it. */
  | "already-registered"
  /** `.kaipu/` is there (items' sidecars) but no workspace identity: not this workspace's folder. */
  | "has-items-no-identity"
  /** No `.kaipu` at all: an empty or plain folder. Never adopted silently. */
  | "not-a-workspace"
  /** The registry could not store the new path. */
  | "not-writable";

/** `workspaces:relocate`: the folder picker, then the workspace is pointed at the folder. */
export type WorkspaceRelocateResult =
  | {
      ok: true;
      workspace: WorkspaceView;
      /** The picked folder is the one it already points at: nothing changed, so no "now points" toast. */
      unchanged?: true;
    }
  | {
      ok: false;
      reason: WorkspaceRelocateRefusal;
      /** The other workspace, for `different` and `already-registered`. */
      workspaceName?: string;
    };

export type WorkspaceRemoveResult =
  | { ok: true }
  | { ok: false; reason: "active" | "last" | "unknown" | "read-only" };

/** Main → window `workspaces:prepare`: flush, ask about unsaved work, close editors. */
export interface WorkspacePrepareRequest {
  requestId: number;
}

/** Window → main `workspaces:prepare-result`. */
export interface WorkspacePrepareResult {
  requestId: number;
  ok: boolean;
}

/** Window → main `window:close-flush-result`: the pending saves are written (or failed, reported). */
export interface WindowCloseFlushResult {
  requestId: number;
}

/** The message main rejects a stale item-scoped call with (features/workspaces). */
export const STALE_WORKSPACE = "stale-workspace";

/**
 * Why an item stayed where it was (features/moving-items-between-workspaces): nothing of it changed
 * in either workspace.
 */
export type MoveRefusal =
  /** No media for that id (moved, renamed or deleted meanwhile), or another item holds it now. */
  | "not-found"
  /** The item's record cannot be read (NIW2-568): it is read-only until it reads again. */
  | "metadata-issue"
  /** A recording or an export is writing: moves wait for it. */
  | "busy"
  /** The destination is not connected, not writable, or its folder holds another workspace. */
  | "target-unavailable"
  /** The item is already in that workspace. */
  | "same-workspace"
  /** The item was dragged out less than 10 seconds ago: the drop may still be reading it. */
  | "dragged-just-now"
  /** An upload of the item is queued or running: cancel it first, then move. */
  | "uploading"
  /** The destination drive has no room for a copy. */
  | "no-room"
  /** The destination already holds this very item (a copied folder). */
  | "already-there"
  /** The destination's tag list cannot be read; moving would lose the item's tags. */
  | "tags-unreadable"
  /** The copy did not match the original byte for byte; the original is untouched. */
  | "checksum-mismatch"
  /** A synced workspace's provider offloaded the media: copying it would download it. */
  | "evicted"
  /** A synced provider may still be delivering the file: a move would remove a half-delivered source. */
  | "still-copying"
  /** "Check and fix files" is running. */
  | "maintenance"
  /** The window's workspace is no longer the active one. */
  | "stale"
  /** A file operation failed; the original is untouched. */
  | "io";

/**
 * An item that did arrive in the target but whose original (or part of it) was kept: the source
 * changed after it was copied (its media, its edit project or any small file), or the target copy
 * could not be confirmed as the one the move placed right before the source would have gone, or
 * the move failed after its commit and recovery could not yet finish removing the source.
 * `source-changed`: the original is not the file that was copied (this includes an offloaded
 * source that looks changed). `not-removed`: it was not proven changed but stayed: a small file
 * that could not be removed (an I/O error), a workspace that was unreachable or a file still
 * offloaded when recovery ran, or a target that could not be verified (nothing was removed).
 * Removing it could have discarded newer data, so it stays. The kept part can be the media, or,
 * when the source media was already removed, only the record and the companions that changed
 * after the copy: then the source lists a record with no media. The user should check both.
 */
export type MoveKeptOriginal = "source-changed" | "not-removed";

/** One item of `workspaces:move-items`. */
export interface MoveItemRef {
  id: string;
  assetId: string;
}

export interface MoveItemsRequest {
  items: MoveItemRef[];
  targetId: string;
}

/**
 * `workspaces:move-items`: a group of single moves, run one after another
 * (features/moving-items-between-workspaces).
 */
export interface MoveItemsResult {
  targetId: string;
  /** `keptOriginal` is set when the copy arrived but the original, or part of it, stayed (the item is in both workspaces). */
  moved: { id: string; newId: string; keptOriginal?: MoveKeptOriginal }[];
  failed: { id: string; reason: MoveRefusal }[];
  /**
   * Not started because the user pressed Stop. A group refused as a whole (busy, stale,
   * maintenance) lists every item in `failed` with that reason and leaves this empty.
   */
  skipped: string[];
}

/** Main → window while a group runs: "Moving 3 of 12". */
export interface MoveProgress {
  /** 1-based index of the item being moved. */
  current: number;
  total: number;
}

/** Why the "Show on my other machines" switch did not change the directory. */
export type DirectoryRefusal = "signed-out" | "flag-off" | "unknown" | "failed" | "read-only";

export type DirectoryChangeResult = { ok: true } | { ok: false; reason: DirectoryRefusal };

/** What this machine needs before an account-directory entry can be opened (features/workspace-directory). */
export type DirectoryVerdict =
  | "open"
  | "install-drive"
  | "waiting-sync"
  | "unsupported-platform"
  | "choose-copy"
  | "invalid";

/** The connection as the directory publishes it; the renderer shows it, and no path comes with it. */
export type DirectoryConnectionView =
  | { kind: "local" }
  | { kind: "cloud-folder"; provider: string; account: string; folder: string };

/** One row of "Open one of my workspaces…". */
export interface DirectoryOpenRow {
  workspaceId: string;
  name: string;
  color: string;
  initials: string;
  connection: DirectoryConnectionView;
  /** The machines' labels from `seenOn`, most recent first. Informational only. */
  seenOn: string[];
  /** This id is registered on this machine already. */
  alreadyHere: boolean;
  verdict: DirectoryVerdict;
  /** Only for `unsupported-platform`. */
  platform?: "linux" | "windows" | "other";
}

export type DirectoryOpenList =
  | { ok: true; rows: DirectoryOpenRow[] }
  | { ok: false; reason: "signed-out" | "flag-off" | "failed" };

export type DirectoryOpenRefusal =
  | "signed-out"
  | "flag-off"
  | "unknown"
  | "not-openable"
  | "cancelled"
  | "read-only"
  /** The folder's identity.json carries another workspace id. */
  | "different"
  /** No identity.json (or it is not an identity): not a Kaipu workspace. */
  | "not-a-workspace"
  /** identity.json did not answer in time (a Drive file still downloading). */
  | "waiting"
  | "unreadable"
  | "failed"
  /** The same workspace is already being opened. */
  | "busy"
  /** Registered, but the switch was refused (a recording is running, and so on). */
  | "switch-refused";

export type DirectoryOpenResult = { ok: true } | { ok: false; reason: DirectoryOpenRefusal };
