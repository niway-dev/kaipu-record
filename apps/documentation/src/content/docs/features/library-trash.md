---
title: Library Trash
description: Kaipu's own Trash inside the workspace folder, where local items wait 30 days while keeping every companion, a crash-safe move recovers on start, and restore or permanent delete is explicit.
lastVerified: 2026-12-28
paths:
  - apps/kaipu-record/src/main/library/vault-trash.ts
  - apps/kaipu-record/src/main/library/library-vault.ts
  - apps/kaipu-record/src/main/library/index.ts
  - apps/kaipu-record/src/main/library/vault-reconcile.ts
  - apps/kaipu-record/src/main/media-protocol.ts
  - apps/kaipu-record/src/shared/types/library-trash.ts
  - apps/kaipu-record/src/shared/media-url.ts
  - apps/kaipu-record/src/renderer/src/pages/screenshot-editor/screenshot-editor-page.tsx
  - apps/kaipu-record/src/preload/index.ts
  - apps/kaipu-record/src/shared/types/electron-api.ts
---

## What it does

Kaipu has its own Trash: a local item that is deleted moves with its media, sidecar, thumbnail,
edit project, assets and webcam into `.kaipu/trash/<trashEntryId>/`, can be restored, can be
deleted immediately, and is purged after 30 days. **There is no Trash screen or rail badge yet**,
and **no cloud link yet**: this step ships the vault primitive, recovery, purge, media thumbnails
and IPC. Existing Delete callers still use `remove` until the Trash screen wires them here.

## How it works

1. An entry is a UUID-named folder (never the asset id: the same asset can be trashed twice)
   with a `manifest.json` written atomically through `LibraryVault.writeAtomic`: version, state
   (`moving` / `trashed` / `restoring`), kind (`trash` / `immediate-delete`), deviceId, assetId,
   original id, original relative paths, trashedAt, bytes, title, media kind.
2. Trash resolves `assetId` to the live id outside locks, takes the item lock then the names lock,
   and re-verifies with the vault's identity resolver. A rename between resolve and lock releases
   both locks and retries once. It writes the manifest as `moving`, renames the **media first**,
   then every companion and the assets folder, then marks the manifest `trashed`. An immediate
   delete uses the same move and removes the entry through its manifest: only paths the manifest
   accounts for, then the manifest, then the now-empty folder. A failure there reports `failed`,
   never rolls the files back, and keeps the manifest so `purgeImmediateDeletes` retries it; a
   folder holding files the manifest does not account for is never deleted.
3. A skip is a typed result, never a thrown batch: `evicted`, `shared-companions`,
   `open-in-editor`, `exporting`, `recording`, `dragging`, `used-by-project`, `not-found`,
   `foreign-workspace`, `failed`. One item's failure is caught per item and the rest continue.
   The screenshot editor holds an editor session while open (its own rename ignores its own hold).
4. In a synced workspace the media, every companion and every file under the assets folder are
   probed for eviction before trashing and before restoring. Moves are `rename` only: `EXDEV` is
   a failure, never a copy across devices (which would change mtime). Restored files use
   `placeNoReplace` in plain folders and `placeByRename` in synced ones, so nothing is overwritten.
5. Restore refuses `already-live` when the asset id is live again. Under the names lock it picks
   the original stem or the next free ` (2)`-style stem, records `restoring` + the new id in the
   manifest, moves companions back first and the media last (the commit point), then removes the
   entry. A changed name is returned as the new id with `renamed: true`. A mid-move failure rolls
   back into `trashed`; a failed rollback stays listed and retryable; a failed cleanup after commit
   still reports success. When a restore crashes or fails with the source and target both present,
   rollback, settle and recovery reconcile the pair: the target copy is removed only when it is
   proven the same file (same device+inode, or byte-identical content). A differing target is left
   alone, the entry keeps its copy and returns to `trashed`, and restore can pick another stem; the
   final entry cleanup deletes only files accounted for by the restored manifest (and set-aside
   copies whose live target exists), never an unrelated file.
6. Recovery handles only this device's entries left in `moving` or `restoring`, taking the
   item lock then names lock (and before Trash use on a workspace switch): `moving` rolls back
   before its media moved or finishes into Trash after; `restoring` rolls back to `trashed` while
   the media is still in the entry (including when both copies exist, reconciling as above) and
   finishes once it is back, reconciling any duplicate companion the same way. Other devices'
   entries are untouched.
7. `purgeExpired(now)` deletes `trash` entries 30 days or older and leftover `immediate-delete`
   entries of this device. Recovery is awaited at start (and on workspace switch with the
   immediate-delete purge); the 30-day purge runs in the background and daily inside the workspace
   gate and vault lease, exiting immediately when no Trash folder exists. The timer is released by
   `appShutdown`; a manifest that does not parse is never purged, listed, emptied or deleted. An
   entry folder whose manifest is already gone is removed only when it holds no files; any file it
   still holds is left because nothing can identify it.
8. IPC `trash:list`, `trash:trash-many`, `trash:restore-many`, `trash:delete-one` and
   `trash:empty` validate every entry id as a UUID in main and broadcast `library:changed` after
   any change or failed move. `kaipu-media://trash-thumb/<entryId>` serves a trashed poster, or a
   screenshot's PNG when it has none, refusing bad UUIDs, foreign workspaces, symlinks and evicted files (409).
   It resolves the path without running or awaiting a recovery sweep, so a grid of thumbnails
   never repeats a failing sweep per row.

## Contracts

- **`.kaipu/trash/` is vault-private:** the reconciler ignores it (`META_ALLOWLIST`), and no
  trunk or unknown entry name is touched. A manifest may only name the exact media/companion
  paths of its original stem; symlinks are rejected everywhere via `lstat` and a symlinked
  `.kaipu` is refused before any move or `rm`.
- **One place at every instant:** a crash or I/O failure leaves the item either live or in one
  entry; recovery decides from what is on disk, never by deleting an uncertain file. The only
  duplicate it removes is a proven-identical copy (same device+inode or byte-identical content);
  a differing live file and the entry's copy are both kept.
- **A corrupt manifest is immutable input:** it may be left on disk indefinitely; nothing in
  the Trash API removes or rewrites it.

## Modes & flags

- **The Trash is not behind a flag:** recovery and purge always run. The
  `library-sweep` and `cloud-uploads` flags belong to later Sweep/Cloud surfaces and never gate
  saving files from the Trash. There is no UI yet; the preload and `electronAPI` methods exist.

## Decisions

- **Kaipu has its own Trash; every user-facing Delete of a local item goes there, and "Delete now"
  is permanent. The system Trash is not used:** one capture can own up to 11 files, the system
  Trash gives the app no way to restore them together, and two trashes would confuse. _Rejected:_
  `shell.trashItem` / the system Trash. _Reopen when:_ users look for captures in the system Trash.
  (The existing Delete callers are not switched yet; the Trash screen does that next.)
- **Trash lives at `.kaipu/trash/<trashEntryId>/` in the same workspace folder and moves by
  rename:** same volume keeps mtime and avoids copying large takes; the reconciler ignores unknown
  `.kaipu` names. _Rejected:_ a Trash outside the workspace or a cross-volume copy. _Reopen when:_
  workspaces span volumes.
- **The local side of a cloud-linked item still enters the Trash, and this step never calls a
  cloud API:** the local files move and restore like any other item; the manifest carries no cloud
  fields yet, so a cloud catalog row is not hidden yet. _Rejected:_ blocking trashing until Cloud
  exists, or deleting the remote copy on trash. _Reopen when:_ hiding the cloud copy and deleting
  it at purge or Delete now lands (the cloud transfer step); users then want to delete only one
  side.
- **The Trash has no feature flag; purge and recovery always run:** a flag must never strand
  files in a folder a user cannot recover or empty. _Rejected:_ putting Trash behind
  `library-sweep`. _Reopen when:_ the owner wants a Trash-specific switch after validating it.

## Gotchas

- **Not built yet:** the Trash screen, rail badge, Delete dialog/toast, cloud link/hide/delete and
  any change to `remove`'s current callers. `screenshot-editor-page` discards an auto-saved item
  permanently only once the next step wires that exception.
- A cloud-only item is not in the local vault and cannot be trashed; a local item with a cloud
  copy is moved locally, while its cloud catalog entry remains visible until the cloud step.
- Another Mac's `moving` / `restoring` entry is left for that Mac; only leftover
  `immediate-delete` entries of this device are purged here.
- `used-by-project` scans other `.edit.json` files for `scene.sources[].assetId`; a project file
  that cannot be read, is not valid JSON (or is evicted) is treated conservatively as used/evicted.
- `trash-thumb` rejects a symlink anywhere below the vault, including the manifest or poster.
- If an entry is left `moving` and another item has taken its original name meanwhile, restore
  reports `failed` and moves nothing; it works once the name is free.
- A workspace switch runs recovery before any Trash list/mutation call (not before a thumbnail
  request). A window's own **screenshot** editor hold is exempt from its own title rename; a
  video-editor hold always blocks a rename, even from the same window (so a stale Retry toast
  cannot move the file under that editor). Another window's rename sees any hold as open.
