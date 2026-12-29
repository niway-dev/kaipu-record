---
title: Library Trash
description: Kaipu's own Trash inside the workspace folder, where local items wait 30 days while keeping every companion, a crash-safe move recovers on start, and restore or permanent delete is explicit, including a linked cloud copy.
lastVerified: 2026-12-28
paths:
  - apps/kaipu-record/src/main/library/vault-trash.ts
  - apps/kaipu-record/src/main/library/library-vault.ts
  - apps/kaipu-record/src/main/library/library-service.ts
  - apps/kaipu-record/src/main/library/index.ts
  - apps/kaipu-record/src/main/cloud/trash-cloud-delete.ts
  - apps/kaipu-record/src/shared/types/library-trash.ts
  - apps/kaipu-record/src/renderer/src/pages/trash/trash-page.tsx
  - apps/kaipu-record/src/renderer/src/features/library/components/trash-confirm-dialog.tsx
---

## What it does

A deleted local item moves with its media, sidecar, thumbnail, edit project, assets and webcam
into `.kaipu/trash/<trashEntryId>/`, can be restored or deleted now, and is purged after 30 days.
The rail badge counts waiting items; the Trash screen shows thumbnail, size, days left and, for
an item with a cloud copy, the date its cloud copy is deleted too. The delete dialog and the
screen say "The cloud copy is deleted too" with that date. A trashed item's cloud copy is kept but
hidden from this Mac's Library until restored or deleted with the Trash.

## How it works

1. An entry folder is a UUID (the same asset can be trashed twice) with an atomically written
   `manifest.json`: state (`moving` / `trashed` / `restoring`), kind (`trash` /
   `immediate-delete`), deviceId, assetId, original id and paths, trashedAt, bytes, title, media
   kind and optional `cloud: { userId, deletePending }`; old manifests stay valid.
2. Trash takes the item lock then the names lock and re-resolves `assetId` (one retry on a
   rename). It skips reserved stems and stems with two media files, holds the sidecar lock across
   its snapshot, marks `moving`, renames the **media first**, then companions, then `trashed`.
   At trash time it records the cloud owner from the signed-in account's catalog when present and
   makes no cloud call. An upload holding the item is cancelled first; if cancel fails the item is
   skipped `uploading`. An immediate delete removes only manifest paths; `deferFinalize` keeps it
   restorable until `purgeImmediateDeletes`.
3. A skip is a typed result, never a thrown batch: `evicted`, `shared-companions`,
   `open-in-editor`, `exporting`, `recording`, `dragging`, `uploading`, `used-by-project`,
   `not-found`, `foreign-workspace`, `failed`. One item's failure does not stop the rest.
4. Synced workspaces probe files for eviction first; moves are `rename` only (`EXDEV` fails).
   Restore refuses `already-live`, picks the original stem or ` (2)`, records `restoring`, moves
   companions first and media last, then removes the entry. A failure rolls back to `trashed`.
5. Recovery settles only this device's `moving` / `restoring` entries under the same locks, at
   start and workspace switch. A copy is removed only when proven identical; uncertain pairs
   keep both and the entry returns to `trashed`, reporting failures so the sweep is not cached.
6. `purgeExpired(now)` removes `trash` entries 30 days or older and this device's leftover
   `immediate-delete` entries; a manifest-less folder only when it holds no files. With a cloud
   copy, the manifest first gets `deletePending: true` (restore is then refused) and local files
   are removed before any server call; the tombstone stays hidden from Trash until confirmed.
   Delete now and Empty Trash use the same path. A not-found answer is success; another account,
   sign-out or an unauthorized answer waits with no request. Pending deletes retry with backoff,
   on the correct account's sign-in and at the next start; a corrupt manifest is never purged.
7. `hiddenTrashAssetIds` hides a trashed item's catalog entry from this Mac's Library (the cache
   keeps it); restore makes it visible again without a network call. A purge that confirms
   removes the entry from the cache too.
8. IPC `trash:list`, `trash:trash-many`, `trash:restore-many`, `trash:delete-one` and
   `trash:empty` validate UUIDs in main and broadcast `library:changed`.
   `kaipu-media://trash-thumb/<entryId>` serves the poster without a recovery sweep and refuses
   bad ids, foreign workspaces, symlinks and evicted files (409).
9. The rail badge counts `trash:list` entries (`trash`-kind state `trashed`; hidden tombstones
   and `immediate-delete` never count), hides at 0, ignores out-of-order replies and clears on
   a workspace switch.
10. The Trash screen lists items with Restore, Delete now and Empty Trash, loading/empty/error
    states; Delete now and Empty Trash confirm first; a failed reload hides the header summary
    and Empty Trash and ignores older replies.
11. Library, detail and Captures deletes use Move to Trash; a skip never falls back to permanent
    delete; Undo/restore after a workspace switch points at the other workspace's Trash. Synced
    warnings and vault refusals stay as before. The screenshot editor's discard stays a permanent
    `library:delete-local`; cloud-only items keep today's behaviour and local-and-cloud items go
    to Trash like any other.

## Contracts

- `.kaipu/trash/` is vault-private: the reconciler ignores it (`META_ALLOWLIST`). A manifest may
  only name the exact media and companion paths of its stem; reserved `originalId`/`restoreId`,
  invalid `cloud` fields and symlinks are rejected via `lstat`.
- A crash or I/O failure leaves the item live or in one entry. Nothing uncertain is deleted.
- A corrupt manifest is never purged, listed, emptied or deleted.
- Cloud deletion runs only for the signed-in account recorded in the manifest, never on trash,
  never while a pending deletion can still be undone, and only after the local files are gone.
- Every "Delete now" and Empty Trash asks in the UI before calling main (`immediate-delete` has
  no prompt of its own); a skip never falls back to a permanent delete.

## Modes & flags

- No flag: recovery, purge, pending cloud deletes, the rail badge and the Trash screen always
  run. `library-sweep` and `cloud-uploads` never gate saving files or finishing a Trash purge.

## Decisions

- **Kaipu has its own Trash; every user-facing Delete of a local item goes there, and "Delete
  now" is permanent:** a capture owns up to 11 files that must come back together. _Rejected:_
  the system Trash. _Reopen when:_ users look for captures there.
- **Trash lives inside the workspace and moves by rename:** keeps mtime and copies nothing.
  _Rejected:_ a Trash outside the workspace. _Reopen when:_ workspaces span volumes.
- **A cloud-linked item keeps its cloud copy hidden while in Trash; purge or Delete now deletes
  it under the recorded account:** hiding avoids a deleted item still showing as cloud; the
  files go first and a tombstone survives offline until confirmed. _Rejected:_ deleting the
  remote copy on trash, or blocking Delete until Cloud exists. _Reopen when:_ users want one side
  deleted from Sweep (then the batch owns the exception).
- **The Trash has no feature flag:** a flag must never strand files a user cannot recover or empty. _Rejected:_ putting it behind `library-sweep`. _Reopen when:_ the owner wants a switch.
- **Delete now is confirmed in the UI, not in main:** main's `immediate-delete` has no prompt, so
  the dialog and Trash page ask before calling it. _Rejected:_ a prompt in main's IPC handler.
  _Reopen when:_ another consumer calls it without the shared dialog.
- **Discarding the screenshot editor's auto-saved capture stays permanent:** it exists only
  because opening the editor auto-saved it and the user discarded it. _Rejected:_ sending that
  discard to the Trash. _Reopen when:_ the owner wants Undo there too.

## Gotchas

- `used-by-project` treats an unreadable, invalid (including non-object JSON) or evicted project
  file as used.
- A stem with two media files is skipped as `shared-companions`; a reserved stem as `not-found`.
- A `moving` entry whose original name was taken restores as `failed` until the name is free.
- Another Mac's `moving` / `restoring` entry is left for that Mac.
- A window's own screenshot hold does not block its title rename; a video-editor hold always does.
- The UI catalog `trash` profile seeds one cloud-linked item and `trash-synced` tags Drive's
  xattr; the cloud dialog state is declared not capturable offline and its error states are
  unit-tested rather than seeded.
