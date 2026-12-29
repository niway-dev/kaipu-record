---
title: Library Sweep
description: Sweep decides old captures in a session — Trash, Keep for 90 days, favourite and upload, Later, Delete now — applies in one batch, can undo every change, and keeps Library favourites.
lastVerified: 2026-12-29
paths:
  - apps/kaipu-record/src/shared/sweep-session.ts
  - apps/kaipu-record/src/shared/types/library-sweep.ts
  - apps/kaipu-record/src/main/library/sweep-service.ts
  - apps/kaipu-record/src/main/library/sweep-flag.ts
  - apps/kaipu-record/src/main/library/library-vault.ts
  - apps/kaipu-record/src/main/cloud/transfers/transfer-service.ts
  - apps/kaipu-record/src/shared/types/library-item.ts
  - apps/kaipu-record/src/shared/types/library-storage.ts
  - apps/kaipu-record/src/renderer/src/features/sweep/use-sweep-session.ts
  - apps/kaipu-record/src/renderer/src/features/sweep/sweep-candidate.ts
  - apps/kaipu-record/src/renderer/src/features/library/hooks/use-local-library.ts
  - apps/kaipu-record/src/renderer/src/features/library/library-filters.ts
  - apps/kaipu-record/src/renderer/src/pages/library/library-page.tsx
  - apps/kaipu-record/src/renderer/src/features/library/components/video-card.tsx
  - apps/kaipu-record/src/renderer/src/features/library/components/item-actions-menu.tsx
  - apps/kaipu-record/ui-catalog/catalog/library.ts
  - apps/kaipu-record/ui-catalog/catalog/library-detail.ts
---

## What it does

Sweep's session decides old local captures: Trash, Keep (hidden from Sweep for 90 days), Cloud
(favourite and upload), Later or Delete now. Nothing changes until the session applies, and a
batch can be undone. Library favourites also work without Sweep: a star badge on the card, one
filter chip, and a toggle in the item menu. The Sweep screen and gestures arrive in step 8.

## How it works

1. Sidecars gain two optional fields, validated in `isSidecarShape`: `favorite?: boolean` and
   `sweepKeptUntil?: number`. Old sidecars stay valid and older app versions keep reading them.
   A raw read keeps absent distinct from `false`, so undo restores the exact previous value.
2. The queue is pure (`shared/sweep-session.ts`): local and local-and-cloud items only,
   oldest first, with an age filter of 30 days (default), 90 days or all. It leaves out
   read-only, cloud-only, uploading, favourites and items whose `sweepKeptUntil` is in the
   future. It is snapshotted when Sweep opens; a later refresh removes disappeared cards without
   adding or reordering, and a refresh never rebuilds the snapshot.
3. The reducer is pure over that snapshot: `trash`, `keep`, `cloud`, `favoriteOnly`, `later`,
   `deleteNow` and `undo`. Later moves the current card to the end once; a second Later on the
   same card is ignored and leaves it undecided. Undo pops the last action, puts the card back in
   its old position and returns it with the direction it left by. Selectors count actions and
   sum bytes freed now (Delete now), in 30 days (Trash), to upload, and progress.
4. `cloud` means favourite plus upload; an item known to be in the cloud only gets the
   favourite. A missing or unreadable catalog cache is unknown and fails closed: favourite saved,
   no upload. `sweepUploadFit` subtracts every upload already decided in the session.
5. Hints are pure: never opened, biggest file, already exported (an export in the lineage names
   the item as its source) and possible duplicate. Duplicate candidates are items of the same
   kind and exact byte size; only those are hashed, bounded, in the background and aborted when
   Sweep closes, on workspace/account changes or a new Sweep. Never hash an evicted file; no hash.
6. `sweep-apply` takes `{ assetId, action }` decisions and returns `{ batchId, applied, failed }`.
   Trash and Delete now reuse step 2's `VaultTrash` (Delete now uses `immediate-delete` with
   `deferFinalize`); one failed item never stops the batch. Uploads are queued after every local
   change, and the call never waits for an upload to finish.
7. `sweep-undo(batchId)` is bound to its workspace and account. It restores trash entries and
   previous `favorite` and `sweepKeptUntil` values (absent stays absent), cancels the batch's
   uploads, and deletes a cloud copy only when the upload was proven new at reserve
   (`currentRevisionId === null`) and the server's current revision read just before delete
   equals the revision this batch uploaded. Unreadable, different or missing keeps the copy and
   reports `cloud-origin-unproven` (different terminal; unreadable retries). A Delete-now entry
   that cannot be restored becomes normal Trash with its cloud reference dropped; undo never
   deletes. Partial undo prunes successes and keeps the batch while anything failed.
8. `sweep-finalize(batchId)` purges that batch's deferred Delete-now entries and nothing else.
   Closing the window, reloading the renderer, switching workspace, switching account or
   opening a new Sweep finalizes affected batches; turning the flag off does not. Quit waits
   while an apply is running but not for queued uploads. If the app exits before finalize, the
   next start's purge covers it; main has no short timer.
9. Closing the window, quitting or switching workspace with an open session applies it through
   `registerSwitchFlush` (`useSweepSession`); the transfer queue survives a restart.
10. Favourites: `library:set-favorite` writes by `id` and `assetId`; the card has a star badge,
    the detail menu toggles it and the Library has a Favourites chip with a count.
11. Catalog states cover the favourite card, chip and menu; the `favorites` profile stars two items.

## Contracts

- Nothing is deleted or moved until apply; undo restores items and previous sidecar values,
  cancels uploads, deletes only proven batch-created copies, and keeps failed work for retry.
- A deferred `immediate-delete` entry ends restored, demoted to normal Trash, or finalized;
  undo failure never deletes it. An app crash is settled by the next start purge.
- The Sweep session never deletes a cloud copy that existed before the batch and never cancels
  another batch's upload. `shared/**` takes no value import from a workspace package; main
  validates every IPC payload.

## Modes & flags

- `library-sweep` is a release flag, off by default. With it off only the Trash and favourites
  show. `sweep-apply`, `sweep-begin` and hashing refuse while off; undo and finalize still work
  for already-applied batches, and turning the flag off does not purge deferred entries.
- Cloud uploads still require `cloud-uploads` and the workspace's Manual upload mode.

## Decisions

- **Up means favourite and upload; an item already in the cloud becomes favourite only:**
  matches the gesture and avoids a second upload. _Rejected:_ a separate upload action. _Reopen when:_ automatic upload ships.
- **Keep hides an item from Sweep for 90 days:** a permanent hide would silently lose items. _Rejected:_ forever. _Reopen when:_ users see the same items too often.
- **Later moves a card to the end once; a second Later does nothing:** keeps the session moving
  without a dead-end loop. _Rejected:_ unlimited Later. _Reopen when:_ usage shows it is needed.
- **Session quota counts planned uploads:** the sixth video cannot pass against space the first
  five already reserved. _Rejected:_ checking each item alone. _Reopen when:_ a server reservation
  replaces the client check.
- **Undo deletes only copies proven created by the batch:** an older cloud copy belongs to the
  user; unproven copies stay and are reported. _Rejected:_ trusting the local catalog cache.
  _Reopen when:_ the server returns a per-batch creation id.
- **Deferred Delete-now entries are finalized when abandoned, next-start purge as crash net:**
  no timer and no restorable orphan in the Trash. _Rejected:_ a short main-process timer.
  _Reopen when:_ undo must survive a restart.

## Gotchas

- A card that leaves the Library between snapshot and apply is `not-found`; one open in an editor
  or uploading gets the Trash's own skip reason.
- `sweep-apply` returns after queueing uploads; progress and failures live in the transfers panel,
  and a failed upload keeps the favourite.
- `sweep-finalize` clears the deferred mark before removal; a failure is picked up by the next
  purge. The revision check reads before `deleteCloudCopy`; another device confirming in between
  is the remaining check-then-delete race.
- The Sweep screen and gestures are step 8; this layer is the session, main batch service and IPC.
