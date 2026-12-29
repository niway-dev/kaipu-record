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

A deleted local item moves with its media, sidecar, thumbnail, edit project, assets and webcam
into `.kaipu/trash/<trashEntryId>/`. It can be restored or deleted now, and is purged after 30
days. **Not built yet:** the Trash screen, rail badge, Delete dialog and toast, and any cloud link
or delete. Existing Delete callers still use `remove`; only the vault, recovery, purge, thumbnails
and IPC exist.

## How it works

1. An entry folder is a UUID (the same asset can be trashed twice) with an atomically written
   `manifest.json`: state (`moving` / `trashed` / `restoring`), kind (`trash` /
   `immediate-delete`), deviceId, assetId, original id and paths, trashedAt, bytes, title, kind.
2. Trash takes the item lock then the names lock and re-resolves `assetId` (one retry on a
   rename). It skips reserved stems and a stem with two media files before moving anything, then
   holds the sidecar lock across its snapshot and companion moves so a concurrent tag/meta write
   cannot recreate the old sidecar. It marks `moving`, renames the **media first**, then
   companions, then marks `trashed`. An immediate delete then removes only manifest paths, the
   manifest, then the empty folder; a failure never rolls back and `purgeImmediateDeletes` retries it.
3. A skip is a typed result, never a thrown batch: `evicted`, `shared-companions`,
   `open-in-editor`, `exporting`, `recording`, `dragging`, `used-by-project`, `not-found`,
   `foreign-workspace`, `failed`. One item's failure does not stop the rest.
4. Synced workspaces probe every file for eviction first. Moves are `rename` only (`EXDEV` fails,
   a copy would change mtime). Restore places files without overwriting.
5. Restore refuses `already-live`, picks the original stem or the next free ` (2)`, records
   `restoring`, moves companions first and the media last (the commit point), then removes the
   entry. A failure rolls back to `trashed`, or stays listed and retryable. Duplicate
   reconciliation checks both paths for eviction before hashing and keeps both if either is
   evicted.
6. Recovery settles only this device's `moving` / `restoring` entries, under the same locks, at
   start and on workspace switch before any Trash list or mutation. When source and target both
   exist, a copy is removed only if proven identical (same inode or bytes); a differing live file
   is left alone and the entry returns to `trashed`. Recovery reports entries it could not settle
   so the sweep is not cached as done; detection before `rm` refuses symlinked path components and
   a failed directory enumeration keeps the entry.
7. `purgeExpired(now)` deletes `trash` entries 30 days or older and this device's leftover
   `immediate-delete` entries, in the background at start and daily. A manifest-less folder is
   removed only when it holds no files.
8. IPC `trash:list`, `trash:trash-many`, `trash:restore-many`, `trash:delete-one` and
   `trash:empty` validate UUIDs in main and broadcast `library:changed` (also when delete/empty
   throws after partial work).
   `kaipu-media://trash-thumb/<entryId>` serves the poster without running a recovery sweep and
   refuses bad ids, foreign workspaces, symlinks and evicted files (409).

## Contracts

- `.kaipu/trash/` is vault-private: the reconciler ignores it (`META_ALLOWLIST`). A manifest may
  only name the exact media and companion paths of its stem; reserved `originalId`/`restoreId` and
  symlinks are rejected via `lstat`.
- A crash or I/O failure leaves the item live or in one entry. Nothing uncertain is deleted.
- A corrupt manifest is never purged, listed, emptied or deleted.
- The device id is loaded once and shared by Trash and tags.

## Modes & flags

- No flag: recovery and purge always run. `library-sweep` and `cloud-uploads` belong to later
  surfaces and never gate saving files from the Trash.

## Decisions

- **Kaipu has its own Trash; every user-facing Delete of a local item goes there (the next PR
  switches the callers), and "Delete now" is permanent:** a capture owns up to 11 files that must
  come back together. _Rejected:_ the system Trash. _Reopen when:_ users look for captures there.
- **Trash lives inside the workspace and moves by rename:** keeps mtime and copies nothing.
  _Rejected:_ a Trash outside the workspace. _Reopen when:_ workspaces span volumes.
- **A cloud-linked item's local side still enters the Trash, with no cloud call:** its catalog row
  stays visible until the cloud step. _Rejected:_ blocking Delete until Cloud exists, or deleting
  the remote copy on trash. _Reopen when:_ hiding and purging the cloud copy lands.
- **The Trash has no feature flag:** a flag must never strand files a user cannot recover or
  empty. _Rejected:_ putting it behind `library-sweep`. _Reopen when:_ the owner wants a switch.

## Gotchas

- `used-by-project` treats an unreadable, invalid (including non-object JSON) or evicted project
  file as used.
- A stem with two media files is skipped as `shared-companions`; a reserved stem is skipped as
  `not-found`.
- A `moving` entry whose original name was taken restores as `failed` until the name is free.
- Another Mac's `moving` / `restoring` entry is left for that Mac.
- A window's own **screenshot** hold does not block its title rename; a video-editor hold always
  does, so a stale Retry toast cannot move the file under that editor. After a rename a screenshot
  hold matches by `assetId`, not by its freed old path.
