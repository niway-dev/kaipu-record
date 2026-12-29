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
  - apps/kaipu-record/src/renderer/src/pages/trash/trash-page.tsx
  - apps/kaipu-record/src/renderer/src/features/library/components/trash-confirm-dialog.tsx
  - apps/kaipu-record/src/renderer/src/features/library/use-trash-actions.ts
  - apps/kaipu-record/src/renderer/src/features/library/use-trash-count.ts
  - apps/kaipu-record/src/renderer/src/shell/sidebar.tsx
  - apps/kaipu-record/src/preload/index.ts
  - apps/kaipu-record/src/shared/types/electron-api.ts
---

## What it does

A deleted local item moves with its media, sidecar, thumbnail, edit project, assets and webcam
into `.kaipu/trash/<trashEntryId>/`, can be restored or deleted now, and is purged after 30 days.
The rail has a Trash entry with a count badge (hidden at 0); the Trash screen shows what waits
with its thumbnail, size and days left. Library, detail and video-editor capture deletes use the
"Move to Trash" dialog (30-day notice, Undo toast, second confirmation for Delete now). **No cloud link yet**: a trashed item's cloud copy is handled by the later cloud transfer step.

## How it works

1. An entry folder is a UUID (the same asset can be trashed twice) with an atomically written
   `manifest.json`: state (`moving` / `trashed` / `restoring`), kind (`trash` /
   `immediate-delete`), deviceId, assetId, original id and paths, trashedAt, bytes, title, kind.
2. Trash takes the item lock then the names lock and re-resolves `assetId` (one retry on a
   rename). It skips reserved stems and stems with two media files, holds the sidecar lock across
   its snapshot and companion moves (a concurrent tag/meta write cannot recreate the old sidecar),
   marks `moving`, renames the **media first**, then companions, then marks `trashed`. An
   immediate delete removes only manifest paths, the manifest and the empty folder; failures
   never roll back and `purgeImmediateDeletes` retries them.
3. A skip is a typed result, never a thrown batch: `evicted`, `shared-companions`,
   `open-in-editor`, `exporting`, `recording`, `dragging`, `uploading`, `used-by-project`,
   `not-found`, `foreign-workspace`, `failed`. One item's failure does not stop the rest.
4. Synced workspaces probe every file for eviction first. Moves are `rename` only (`EXDEV` fails,
   a copy would change mtime). Restore places files without overwriting.
5. Restore refuses `already-live`, picks the original stem or the next free ` (2)`, records
   `restoring`, moves companions first and the media last (the commit point), then removes the
   entry. A failure rolls back to `trashed`, or stays listed and retryable. Duplicate
   reconciliation checks both paths for eviction before hashing and keeps both if either is evicted.
6. Recovery settles only this device's `moving` / `restoring` entries, under the same locks, at
   start and on workspace switch before any Trash list or mutation. When source and target both
   exist, a copy is removed only if proven identical (same inode or bytes); a differing live file
   is left alone and the entry returns to `trashed`. Recovery reports entries it could not settle
   so the sweep is not cached as done; detection before `rm` refuses symlinked path components
   and a failed directory enumeration keeps the entry.
7. `purgeExpired(now)` deletes `trash` entries 30 days or older and this device's leftover
   `immediate-delete` entries, in the background at start and daily. A manifest-less folder is
   removed only when it holds no files.
8. IPC `trash:list`, `trash:trash-many`, `trash:restore-many`, `trash:delete-one` and
   `trash:empty` validate UUIDs in main and broadcast `library:changed` (also when delete/empty
   throws after partial work). `kaipu-media://trash-thumb/<entryId>` serves the poster without a
   recovery sweep and refuses bad ids, foreign workspaces, symlinks and evicted files (409).
9. The rail badge counts `trash:list` entries (only `trash`-kind state `trashed`; an
   `immediate-delete` never counts), hides at 0, ignores out-of-order replies, and clears
   immediately on a workspace switch before reloading.
10. The Trash screen lists thumbnail, name, size, "Deleted in N days", the header total freed as
    items expire, and Restore, Delete now and Empty Trash, with loading, empty and error states.
    Restore reports a taken name and explains `already-live`, `evicted`, `not-found` and `failed`
    in plain words; Delete now and Empty Trash confirm first. A failed reload hides the header
    summary and Empty Trash and ignores older replies; a workspace switch clears old entries.
11. Library, detail and Captures deletes use Move to Trash: a skip shows its reason and never
    falls back to permanent delete; Undo/restore after a workspace switch points at the other
    workspace's Trash. In a synced folder the move warning says it leaves every Mac and keeps
    using cloud storage until purged; the Delete now warning says it is deleted from the cloud on
    every device. Vault refusals use the shared refusal toast. **Exception:** the screenshot
    editor's discard of its auto-saved item stays a permanent `library:delete-local`. Cloud-only
    items keep today's behaviour; a local item with a cloud copy goes to Trash like any other.

## Contracts

- `.kaipu/trash/` is vault-private: the reconciler ignores it (`META_ALLOWLIST`). A manifest may
  only name the exact media and companion paths of its stem; reserved `originalId`/`restoreId` and
  symlinks are rejected via `lstat`.
- A crash or I/O failure leaves the item live or in one entry. Nothing uncertain is deleted.
- A corrupt manifest is never purged, listed, emptied or deleted.
- The device id is loaded once and shared by Trash and tags.
- Every "Delete now" and Empty Trash asks in the UI before calling main (`immediate-delete` has no prompt of its own); a skip never falls back to a permanent delete.

## Modes & flags

- No flag: recovery, purge, the rail badge and the Trash screen always run. `library-sweep` and
  `cloud-uploads` belong to later surfaces and never gate saving files from the Trash.

## Decisions

- **Kaipu has its own Trash; every user-facing Delete of a local item goes there, and "Delete
  now" is permanent:** a capture owns up to 11 files that must come back together. _Rejected:_
  the system Trash. _Reopen when:_ users look for captures there.
- **Trash lives inside the workspace and moves by rename:** keeps mtime and copies nothing.
  _Rejected:_ a Trash outside the workspace. _Reopen when:_ workspaces span volumes.
- **A cloud-linked item's local side still enters the Trash, with no cloud call:** its catalog row
  stays visible until the cloud step. _Rejected:_ blocking Delete until Cloud exists, or deleting
  the remote copy on trash. _Reopen when:_ hiding and purging the cloud copy lands.
- **The Trash has no feature flag:** a flag must never strand files a user cannot recover or
  empty. _Rejected:_ putting it behind `library-sweep`. _Reopen when:_ the owner wants a switch.
- **Delete now is confirmed in the UI, not in main:** main's `immediate-delete` has no prompt, so the dialog and Trash page ask before calling it. _Rejected:_ a prompt in main's IPC handler. _Reopen when:_ another consumer calls it without the shared dialog.
- **Discarding the screenshot editor's auto-saved capture stays permanent:** it exists only because opening the editor auto-saved it and the user discarded it. _Rejected:_ sending that discard to the Trash. _Reopen when:_ the owner wants Undo there too.

## Gotchas

- `used-by-project` treats an unreadable, invalid (including non-object JSON) or evicted project file as used.
- A stem with two media files is skipped as `shared-companions`; a reserved stem as `not-found`.
- A `moving` entry whose original name was taken restores as `failed` until the name is free.
- Another Mac's `moving` / `restoring` entry is left for that Mac.
- A window's own **screenshot** hold does not block its title rename; a video-editor hold always
  does, so a stale Retry toast cannot move the file under that editor. After a rename a screenshot
  hold matches by `assetId`, not by its freed old path.
- The UI catalog `trash`/`trash-synced` profiles seed trashed items and tag `identity.json` with
  Drive's xattr; the Trash error state is unit-tested and not capturable in the seeded vault.
