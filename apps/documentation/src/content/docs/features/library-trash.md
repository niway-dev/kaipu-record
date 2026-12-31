---
title: Library Trash
description: Kaipu's own Trash inside the workspace folder, where local items wait 30 days while keeping every companion, a crash-safe move recovers on start, and restore or permanent delete is explicit, including a linked cloud copy.
lastVerified: 2026-12-29
paths:
  - apps/kaipu-record/src/main/library/vault-trash.ts
  - apps/kaipu-record/src/main/library/library-vault.ts
  - apps/kaipu-record/src/main/library/library-service.ts
  - apps/kaipu-record/src/main/library/index.ts
  - apps/kaipu-record/src/main/library/vault-reconcile.ts
  - apps/kaipu-record/src/main/media-protocol.ts
  - apps/kaipu-record/src/main/cloud/trash-cloud-delete.ts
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

A deleted local item moves with its media, sidecar, thumbnail, edit project, assets and webcam into `.kaipu/trash/<trashEntryId>/`, can be restored or deleted now, and is purged after 30 days. The rail badge counts waiting items; the Trash screen lists thumbnail, size, days left and, for a cloud-linked item, the date its cloud copy is deleted too. Delete dialogs and the screen say "The cloud copy is deleted too" with that date. A trashed item's cloud copy stays hidden from this Mac's Library until restored or deleted with the Trash.

## How it works

1. An entry folder is a UUID (the same asset can be trashed twice) with an atomically written `manifest.json`: state (`moving` / `trashed` / `restoring`), kind (`trash` / `immediate-delete`), deviceId, assetId, original id and paths, trashedAt, bytes, title, media kind and optional `cloud: { userId, deletePending }`; old manifests stay valid.
2. Trash takes the item lock then the names lock and re-resolves `assetId` (one retry on a rename). It skips reserved stems and stems with two media files, holds the sidecar lock across its snapshot, marks `moving`, renames the **media first**, then companions, then `trashed`. At trash time it records the cloud owner from the signed-in catalog when present and makes no cloud call. A held upload is cancelled only after every refusing check has passed; if cancel fails the item is skipped `uploading`. An immediate delete removes only manifest paths; `deferFinalize` keeps it restorable until explicit finalize.
3. A skip is a typed result, never a thrown batch: `evicted`, `shared-companions`, `open-in-editor`, `exporting`, `recording`, `dragging`, `uploading`, `used-by-project`, `not-found`, `foreign-workspace`, `failed`. One item's failure does not stop the rest. A listed entry whose cloud copy the current session does not own reads "Uploaded to another account or server" ([server profiles](/features/server-profiles/)).
4. Synced workspaces probe files for eviction first; moves are `rename` only (`EXDEV` fails, a copy would change mtime). Restore refuses `already-live`, picks the original stem or ` (2)`, records `restoring`, routes files through safe placement without overwriting, moves companions first and media last (the commit point), then removes the entry. A failure rolls back to `trashed` or stays listed and retryable. Duplicate reconciliation checks both paths for eviction before hashing and keeps both if either is evicted.
5. Recovery settles only this device's `moving` / `restoring` entries under the same locks, at start and on workspace switch, before any Trash list or mutation. When source and target both exist, a copy is removed only if proven identical (same inode or bytes); a differing live file is left and the entry returns to `trashed`. Recovery reports entries it could not settle so the sweep is not cached as done; detection before `rm` refuses symlinked path components and a failed enumeration keeps the entry.
6. `purgeExpired(now)` removes `trash` entries 30 days or older and this device's leftover
   `immediate-delete` entries; a manifest-less folder only when it holds no files. Deferred
   immediate-delete entries survive timers and same-process recovery (workspace switch) and are
   purged only by explicit `finalizeImmediateDeletes` or fresh-process crash recovery. The Sweep
   session finalizes, restores or demotes every deferred entry it abandons (see
   [library sweep](/features/library-sweep/)); finalize clears the deferred mark first (so timers
   can finish a failure) and accepts unlisted files. `purgeExpired`
   runs for every available registered workspace, not only the active one. With a cloud
   copy, the manifest first gets `deletePending: true` (restore is then refused) and local files are
   removed before any server call; the tombstone stays hidden until confirmed. Delete now and Empty
   Trash still remove unlisted files such as `.DS_Store` as before; automatic purge checks unlisted
   files before deleting anything and leaves everything untouched. A failed local removal reverts
   `deletePending` only while the media still exists. A not-found answer is success; 403 waits.
   Another account, sign-out or 401 waits with no request. Pending deletes retry with backoff, on
   the right account's sign-in and at next start; malformed manifests are never purged.
7. `hiddenTrashAssetIdsIn` hides a trashed item's catalog entry from every registered workspace's
   Library (the cache keeps it); restore makes it visible again without a network call. A confirmed
   purge removes the entry from the cache too. Pending cloud deletes retry for all registered
   workspaces, not only the active one, under the workspace gate and vault activity; a
   disconnected folder waits for its next availability check.
8. IPC `trash:list`, `trash:trash-many`, `trash:restore-many`, `trash:delete-one` and `trash:empty`
   validate UUIDs in main and broadcast `library:changed` (also when delete/empty throws after
   partial work). `kaipu-media://trash-thumb/<entryId>` serves the poster without a recovery sweep
   and refuses bad ids, foreign workspaces, symlinks and evicted files (409).
9. The rail badge counts `trash:list` entries (only `trash`-kind state `trashed`; tombstones and
   `immediate-delete` never count), hides at 0, ignores out-of-order replies and clears immediately
   on a workspace switch.
10. The Trash screen lists thumbnail, name, size, "Deleted in N days", the header total freed as
    items expire, and Restore, Delete now and Empty Trash, with loading, empty and error states.
    Restore reports taken names and explains `already-live`, `evicted`, `not-found` and `failed` in
    plain words; Delete now and Empty Trash confirm first. A failed reload hides the header summary
    and Empty Trash and ignores older replies; a workspace switch clears old entries.
11. Library, detail and Captures deletes use Move to Trash: a skip shows its reason and never falls
    back to permanent delete; Undo/restore after a workspace switch points at the other workspace's
    Trash. In a synced folder the move warning says it leaves every Mac and keeps using cloud
    storage until purged; the Delete now warning says it is deleted from the cloud on every device.
    Vault refusals use the shared refusal toast. **Exception:** the screenshot editor's discard of
    its auto-saved item stays a permanent `library:delete-local`. Cloud-only items keep today's
    behaviour; a local item with a cloud copy goes to Trash like any other.

## Contracts

- `.kaipu/trash/` is vault-private: the reconciler ignores it (`META_ALLOWLIST`). A manifest may only
  name the exact media and companion paths of its stem; reserved `originalId`/`restoreId`, invalid
  `cloud` fields and symlinks are rejected via `lstat`.
- A crash or I/O failure leaves the item live or in one entry. Nothing uncertain is deleted.
- A corrupt manifest is never purged, listed, emptied or deleted. The device id is loaded once and
  shared by Trash and tags.
- Cloud deletion runs only for the signed-in account recorded in the manifest, never on trash and
  only after the local files are gone. A deferred immediate-delete is never purged while Undo is open.
- Every "Delete now" and Empty Trash asks in the UI before calling main (`immediate-delete` has no
  prompt of its own); a skip never falls back to a permanent delete.

## Modes & flags

- No flag: recovery, purge, pending cloud deletes, the rail badge and the Trash screen always run.
  `library-sweep` and `cloud-uploads` never gate saving files or finishing a Trash purge.

## Decisions

- **Kaipu has its own Trash; every user-facing Delete of a local item goes there, and "Delete now"
  is permanent:** a capture owns up to 11 files that must come back together. _Rejected:_ the
  system Trash. _Reopen when:_ users look for captures there.
- **Trash lives inside the workspace and moves by rename:** keeps mtime and copies nothing. _Rejected:_ a Trash outside the workspace. _Reopen when:_ workspaces span volumes.
- **A cloud-linked item keeps its cloud copy hidden while in Trash; purge or Delete now deletes it under the recorded account:** hiding avoids a deleted item still showing as cloud; files go first and a tombstone survives offline until confirmed. _Rejected:_ deleting the remote copy on trash, or blocking Delete until Cloud exists. _Reopen when:_ users want one side deleted from Sweep (the batch owns that exception).
- **The Trash has no feature flag:** a flag must never strand files a user cannot recover or empty. _Rejected:_ putting it behind `library-sweep`. _Reopen when:_ the owner wants a switch.
- **Delete now is confirmed in the UI, not in main:** main's `immediate-delete` has no prompt, so the dialog and Trash page ask before calling it. _Rejected:_ a prompt in main's IPC handler. _Reopen when:_ another consumer calls it without the shared dialog.
- **Discarding the screenshot editor's auto-saved capture stays permanent:** it exists only because opening the editor auto-saved it and the user discarded it. _Rejected:_ sending that discard to the Trash. _Reopen when:_ the owner wants Undo there too.

## Gotchas

- `used-by-project` treats an unreadable, invalid (including non-object JSON) or evicted project file as used.
- A stem with two media files is skipped as `shared-companions`; a reserved stem as `not-found`.
- Sweep's Free it now confirms, then applies that batch's Trash choices as Delete now: the entries
  become deferred `immediate-delete` entries and are finalized with the batch's toast close.
- A `moving` entry whose original name was taken restores as `failed` until the name is free.
- Another Mac's `moving` / `restoring` entry is left for that Mac.
- A window's own **screenshot** hold does not block its title rename; a video-editor hold always does,
  so a stale Retry toast cannot move the file under that editor. After a rename a screenshot hold
  matches by `assetId`, not by its freed old path.
- The UI catalog `trash`/`trash-synced` profiles seed trashed items and tag Drive's xattr; the
  cloud-dialog state is not capturable offline and the Trash error state is unit-tested.
