---
title: Moving items between workspaces
description: How a finished recording or screenshot moves to another workspace with all its Kaipu files, keeps its identity, and is never left with zero copies, even if the app dies mid-move.
lastVerified: 2026-12-11
paths:
  - apps/kaipu-record/src/main/workspaces/move-item.ts
  - apps/kaipu-record/src/main/workspaces/move-group.ts
  - apps/kaipu-record/src/main/workspaces/index.ts
  - apps/kaipu-record/src/main/library/item-lock.ts
  - apps/kaipu-record/src/main/library/drag-ledger.ts
  - apps/kaipu-record/src/main/library/video-edit-session.ts
  - apps/kaipu-record/src/main/screenshots/screenshot-save.ts
  - apps/kaipu-record/src/shared/types/workspaces.ts
  - apps/kaipu-record/src/renderer/src/features/workspaces/move
---

## What it does

A capture lands in the active workspace, and sometimes that is the wrong one. The user moves a
finished item (one, or a selection) to another workspace from the Library. The item arrives whole
and unchanged: media, sidecar, thumbnail, cursor track, edit project, slide assets and webcam
track. At every instant at least one complete, listed copy exists. The worst visible state, until
healed, is the item in both workspaces under the same `assetId`, never zero copies.

A move across workspaces is the one case where Kaipu moves the original. Export paths still never
replace it. A user-issued move is an action on the item, like Delete, and the bytes arrive
verified. See [Workspaces](/features/workspaces/) for identity and the switch gate, and the
[library vault](/desktop/library-vault/) for the file layout.

## How it works

1. The mover takes the item lock, then re-checks inside it that the media still exists and still
   matches what the Library showed. Preconditions run here and refuse before anything is touched:
   recording or export busy, target not connected or not writable, same workspace, "dragged just
   now", no room for a copy, a duplicate `assetId` in the target, an unreadable tag registry.
2. The item's drag artifacts are cleared from the source, and a journal entry is written to
   `workspace-moves/` in userData with the media identity (size, mtime, sha256).
3. The target record is reserved first, under the names lock, with the item's `assetId`. A name
   collision takes the next free " (2)" tail, as in [library file names](/features/library-file-names/).
   Then the small files are copied and the target sidecar is written with remapped tags.
4. The media moves: a hard link to the target name on the same volume, otherwise a copy into the
   target's `.kaipu/tmp/move-<id>/`, a sha256 compare, and a rename into place. Nothing is ever
   replaced. **This is the commit point.** A mismatch aborts and the source stays untouched.
5. The journal is marked committed, the cache stamps are rewritten for the new file when they
   matched the source, then the source media and its small files are deleted, then the journal.
6. Healing runs at startup and before each new move. It looks at both disks, verifies the media
   against the journal and rolls forward when the target holds the verified media, or rolls back
   when it does not. Unusual cases are quarantined and the journal is kept.
7. A group move runs the single move once per item, in screen order, holding the switch lock from
   the first item to the last. A failure does not stop the rest, and Stop finishes the item in
   flight and starts no more. The result lists what moved and what stayed, each with a reason.

## Contracts

- **Identity is kept.** `assetId`, `derivedFromAssetId`, title and every sidecar field move
  unchanged. A target that already holds the same `assetId` refuses the move as "already there".
- **One item lock for every writer.** The edit-session save, screenshot save, text recognition,
  transcription, rename, delete and the move all take it, keyed by workspace and item, before the
  sidecar lock. A save queued behind a move finds no media and is refused with `item-moved`; it
  writes nothing.
- **Tags remap by name.** Each tag becomes the target's live tag with the same slug, created with
  the same name and color if missing, before the sidecar is written. An untrustworthy target
  registry refuses with `tags-unreadable` before anything is copied.
- **Edit-project freshness survives.** A project that matched the source stays fresh; a stale one
  stays stale.
- **Drag copies and staging files never move.** A drag of the item younger than 10 seconds
  refuses the move ("dragged just now"); older artifacts are deleted from the source first.

## Decisions

- **Hard link on the same volume, otherwise copy, verify, then delete:** a link is atomic, keeps
  the inode, size and mtime, and refuses to overwrite where a rename would. A copy is checked by
  sha256 before the source goes. _Rejected:_ always copying (doubles disk and time for multi-GB
  takes with no safety gain on one device), and reusing the generic `moveFile` (an unverified
  copy then unlink could replace the only good file on a failing drive). _Reopen when:_ not
  stated; the cases that break it are the synced-folder reopen signals below.
- **The media is the commit point, and the journal is only a hint:** the rename and the journal
  update are two operations, so healing decides from what is on disk, never from the phase, and a
  side is deleted only when the other is verified complete. _Rejected:_ a journal inside either
  folder (either may be the unplugged one when healing runs; userData is always there). _Reopen
  when:_ moves must be undone as one action or run as a transaction, for example an interrupted
  group must resume or be all-or-nothing.
- **The target sidecar is durable before the media arrives:** every target file then sits behind a
  record carrying the `assetId`, so a rollback removes only files under that record. Tags created
  by a rolled-back move remain as unused tags, which is accepted over a dangling id.
- **Keep the `assetId`:** the cloud link, lineage and the "same as cloud" comparison depend on it.
  _Rejected:_ a new `assetId` in the target (breaks all three and duplicates cloud bytes on the
  next upload). _Reopen when:_ not stated.
- **A collision takes " (2)", never overwrites or asks, and tags remap by name:** an overwrite
  loses an item, a dialog for a rare case is friction, and tag ids are per workspace so a copied
  id could collide with another tag of the same name. _Rejected:_ overwrite, ask, copying tag
  ids. _Reopen when:_ not stated.
- **A group move is N single moves, not a transaction:** each item keeps its own lock, journal
  and healing, so every state is a valid library. The group is not journaled and does not resume;
  the user selects the rest again. _Reopen when:_ a group must resume or be all-or-nothing.
- **Moving a recording suggests moving its exports:** the dialog counts exports from the loaded
  list (`derivedFromAssetId` equal to the recording's `assetId`) and offers "Move all" or "Move
  only the recording". There is no reverse hint, cloud-only exports are not counted, and a
  left-behind export shows no warning. _Rejected:_ a lineage lookup on every list. _Reopen when:_
  left-behind exports must show that their source moved, or follow it without asking.
- **Only the files under `.kaipu/<id>*` move:** _Reopen when:_ an item gains a file outside that
  pattern, such as a screenshot scene document.
- **(Not built) Synced workspaces:** the design was to always copy when a side is a File Provider
  folder, verify at the final path, keep scratch outside the folder, and refuse an evicted
  source or an unread target identity. The app does not detect a synced folder yet, so none of
  this exists. _Reopen when:_ a sync provider replaces, renames or conflict-copies a file after
  it was verified, which would make "verified in place" unsafe.
- **(Not built) The cloud step:** the cloud asset's `workspaceId` is never set after a move, and a
  cloud-only item cannot be moved; the menu only explains why. There is no `workspaceId` on the
  server yet.

## Gotchas

- A quarantined journal entry is only logged at every start. No screen surfaces it and a person
  must resolve it.
- The "Move to" entry is not disabled for an item dragged just now; the move is refused with that
  reason instead.
- Between two items of a group, some are in the target and the rest in the source; each is whole.
- A move across two Macs sharing a synced folder is not supported: the journal is local and there
  is no cross-machine lock.
