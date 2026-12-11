---
title: Library file names and reconcile
description: How a library item's file name follows its title, how new captures are named, and how one user-triggered pass reconciles the library with its folder without deleting or guessing anything.
lastVerified: 2026-12-11
paths:
  - apps/kaipu-record/src/main/library/file-stem.ts
  - apps/kaipu-record/src/main/library/library-vault.ts
  - apps/kaipu-record/src/main/library/vault-reconcile.ts
  - apps/kaipu-record/src/main/library/safe-place.ts
  - apps/kaipu-record/src/main/library/vault-activity.ts
  - apps/kaipu-record/src/main/library/item-lock.ts
  - apps/kaipu-record/src/shared/default-capture-name.ts
  - apps/kaipu-record/src/shared/media-url.ts
  - apps/kaipu-record/src/renderer/src/features/library/rename-outcome.ts
  - apps/kaipu-record/src/renderer/src/features/library/reconcile
---

## What it does

The vault is a plain folder, so the names a user sees there matter. Renaming an item renames its
file and every companion, and new captures get readable names (`Kaipu Recording 2026-10-29 at
13.51.00`, also `Kaipu Screenshot` and `Kaipu GIF`). When the folder and the library disagree (items
that predate renaming, a file renamed or removed in Finder or Explorer, a restored backup, a failed
rename), a banner and a Settings, Files button offer "Check and fix files"; a dialog lists the changes
and "Fix all" runs one pass. Technical reference: [Library vault](/desktop/library-vault/).

## How it works

1. A local id is the file name without extension. The title stays in the sidecar as typed;
   `fileStemFromTitle` projects it to a safe stem (NFKC, forbidden and control characters to spaces,
   trimmed dots, reserved Windows names prefixed, at most 100 code points and 180 bytes). A stem
   never owns another stem's files: `.edit`, `.cursor`, `.edit.meta` endings and `tags` are altered
   (`Kaipu tags`). An empty projection falls back to the default name.
2. Every writer reserves its stem with `allocateId` under one names lock; a taken stem (media or
   companion) gets ` (2)`, ` (3)`.
3. `renameItem({ id, assetId }, title)` resolves the item by identity under that lock, saves the
   title, copies the companions, renames the media file as the single commit, then deletes the old
   companions. The list is driven by media files, so a crash leaves no half item.
4. A locked file (Windows `EPERM`, `EBUSY`, `EACCES`, retried about 1.5 s), a running export or an
   open video editor keeps its old name. The title is saved, the outcome is `kept-old-name`, and a
   toast offers Retry.
5. A scan finds drift and shows the banner. Nothing changes until the user presses the button, and
   pressing it again finds nothing to do. "Fix all" waits for recordings and exports to end, then
   enters maintenance mode: entry points are refused, not queued, and editors retry afterwards.
6. A planner renames items whose title and file name differ through `renameItem`, handling chains and
   cycles by giving the item still waiting the first free suffix. Old automatic titles (a user title that
   looks automatic too) become the default capture name from the capture date; an export of one takes
   its source's new name plus the same suffix.
7. A file with no record is adopted as a new item under its disk name. A record or companion with no
   media moves to `.kaipu/orphans/<timestamp>-<uuid>/` with a manifest; a record whose `assetId` is in
   the cached cloud catalog becomes cloud-only instead, keeping its tags. Ambiguous cases are listed
   and left alone.

## Contracts

- **`assetId` is the identity; the local id is the stem.** The id changes on rename, is valid only until
  the next one and is never persisted. Routes, the cloud catalog, tags and export provenance key on
  `assetId`. [Moving items between workspaces](/features/moving-items-between-workspaces/) relies on
  the same rule.
- **`kaipu-media://` URLs carry the id percent-encoded** through one helper (400 on a malformed
  escape) and are valid for the current id only. Name comparisons use `fsFold` (NFKC plus case
  folding), stricter than APFS or NTFS: a false match costs a ` (2)`, a missed one merges two items.
- **A sidecar write never creates a record** for an id with neither sidecar nor media, so a write queued
  behind a rename cannot resurrect the old stem. An unreadable sidecar is reported (`unreadable-record`)
  and never written; `list()` shows it read-only.
- **Every vault entry point takes an admission lease**, released when a renderer's page goes away.
- **Every byte placed at a vault path goes through `safe-place.ts`** (`placeNoReplace`): a hard link,
  else an exclusive copy; an existing destination is "taken". Callers release only what they own, never
  `remove(id)`.

## Decisions

- **The file name follows the title; the title stays in the sidecar and the name is a projection:** the
  folder is the product's promise, and a renamed item must be findable in Explorer. _Rejected:_ id equals
  `assetId` with an index (a rebuilt or persisted index, a vault unreadable without the app, a migration
  of every vault), a fixed name shown in the UI (the user is in the folder when they look), a pointer in
  the sidecar (two names forever), an authoritative file name (loses titles a file name cannot hold).
  _Reopen when:_ a second durable consumer of the local id appears; the index is then right.
- **A locked file keeps its name and a toast with Retry tells the user, never a modal:** the title is what
  they asked for, and the lock (antivirus, a preview pane) is invisible to them. _Rejected:_ confirming
  or blocking. _Reopen when:_ the app's own streams block the rename on Windows.
- **The media rename is the commit and relies on atomic rename.** _Reopen when:_ a filesystem with
  non-atomic rename is supported officially.
- **Reconcile is on demand only, with no watcher and no startup migration:** the app is local-only, so a
  defect in an automatic pass over a whole vault cannot be fixed before it has run, and the user sees the
  problem first. A watcher needs debouncing and writer-awareness for the same logic. _Reopen when:_
  external renames need real-time following, or auto-update ships and a startup migration deserves a
  second look.
- **The file name is the only link between a file and its record, with no pairing by inode, hash or
  date:** inode reuse, unstable file ids on exFAT and SMB, name swaps and restored backups pair wrongly,
  silently moving one item's tags and edits onto another file. _Reopen when:_ lost tags after Finder
  renames justify an assisted orphans list (not built).
- **Title and file name differ: the file takes the title. A file with no record: its disk name wins:** a
  Finder rename is intentional. _Accepted:_ a Finder rename makes a new item and the old tags and edits
  stay in the orphans folder; a swap of two names swaps tags and edits undetected.
- **Nothing is deleted; orphans move and the manifest precedes the moves:** the user decides what is
  deleted, and the record still carries tags, edits and an identity. The entry completes only after every
  file moved, so the next run finishes a crash. Only ENOENT reads as absent, and an unreadable manifest
  fails closed (`unreadable-orphan-run`). _Rejected:_ deleting, and a journal (its own crash windows).
- **Ambiguous cases are listed, never fixed (duplicate `assetId`, two media files on one stem,
  overlapping companion paths, vault-owned record paths, unreadable records):** choosing is a guess
  about intent. _Reopen when:_ not stated.
- **Maintenance refuses operations instead of queueing them:** a queued request would wake up holding a
  name the planner gave to another item. The flag is checked only at entry points.
- **Placement never replaces, within a stated threat model:** no data loss against the app's own
  concurrency, a crash, an I/O error, or a file that exists or arrives before the no-replace step. Not
  covered: another process swapping a path between two calls (Node has no `renameat2`); there an
  identity merely observed is never authority to delete. File identity is device plus inode, read from
  this operation's own handle. _Reopen when:_ not stated.

## Gotchas

- `not built`: an orphans list with reassignment, restore or emptying (orphans are readable only
  through their manifest), and protection across processes (maintenance mode is per process).
- Legacy ids keep their stems until fixed; `humanizeId` shows them as the default name.
- The video editor keeps its source id while open and main refuses to move its file (`editing`); an
  editor that wants renames must re-key on `id`. An export is protected by `busy`, not its URL.
- On a case-sensitive filesystem `demo` and `Demo` can coexist and collide when synced elsewhere
  (accepted). Without hard links (exFAT, shares) a rename copies the recording.
- Windows rename behavior comes from libuv and Microsoft docs; no manual Windows check is recorded.
