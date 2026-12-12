---
title: Library lineage and exports that never replace the original
description: Every export of a recording is a new library item linked to its source by assetId. The original is never overwritten, only deleted by the user, and the library shows which items came from which and whether the edits reached a file.
lastVerified: 2026-12-12
paths:
  - apps/kaipu-record/src/renderer/src/features/video-editor/export
  - apps/kaipu-record/src/renderer/src/features/library/lineage.ts
  - apps/kaipu-record/src/main/library/edit-project-probe.ts
  - apps/kaipu-record/src/main/library/video-edit-session.ts
  - apps/kaipu-record/src/main/library/import-video.ts
  - apps/kaipu-record/src/main/library/gif-save.ts
  - apps/kaipu-record/src/renderer/src/features/prepare/use-prepare-copy.ts
---

## What it does

Exporting an edited recording, preparing a copy for a destination, or making a GIF always adds a new
item to the library. The original recording stays as it was, with its cursor track and edit
session, so the user can export again with other settings. The library links each copy to its
source, lists the family of an item, and badges a recording whose edits are in no file yet.

## How it works

1. The editor export creates a new recording of kind `export` and finalizes it with
   `derivedFromAssetId` set to the source's `assetId` (`export-runner.ts`; `use-video-export.ts`
   only drives it). Prepare/Share copies run the same runner from `use-prepare-copy.ts`, and the
   GIF export saves through `main/library/gif-save.ts`, both stamping the source the same way.
2. No code path replaces or removes the original. Vault placement never replaces a file either (see
   [library file names](/features/library-file-names/)); the one confirmed replace in the recorder
   only salvages a stranded take to a path the user picked. Deleting the original is the user's own
   action from the library.
3. Import (`main/library/import-video.ts`) makes a copy of a file with no source link
   (`derivedFromAssetId` null), so an imported video is an original in the library.
4. `lineage.ts` derives everything from the list the library already holds, with no IPC: a map by
   `assetId` and, per source, its exports (videos and GIFs) newest first. A master is an item with no
   source that is not a GIF. The family of an item is the root plus every descendant, so copies of
   copies show one list. A broken link gives a family with no master, shown as "Source recording was
   deleted".
5. Exports survive deleting their source: they are complete files and stay playable.
6. After an export, the editor saves the session again with an "exported" flag.
   `video-edit-session.ts` then writes the session's own save time into `exportedSavedAt`, and every
   other save carries the previous stamp forward. `probeEditSession` reads both stamps per item.
7. `editBadge` decides the badge for a recording with a session. No export of it in the list reads
   "Edited · not exported". With an export, `exportedSavedAt` equal to the session's save time reads
   "Edited", and anything else reads "Latest edits not exported". Exports, screenshots and items
   without a session never carry a badge.
8. Titles of exports come from `exportTitle`: a localized "(edited)" suffix, a destination name for
   presets, "(for sharing)" for whole-recording copies. Two items with the same title are allowed;
   the second one's file name takes the first free ` (2)`.
9. The export dialog tells the user that the original and its library thumbnail still show
   everything, and the Prepare page warns that unexported edits are not in the file about to be
   sent.

## Contracts

- **The editor never overwrites, truncates, moves or deletes the original, its cursor track or its
  edit session.** Only the user deleting the original removes it.
- **An export is its own recording.** It can be shared, uploaded, re-edited with a new session or
  deleted without touching its source.
- **Lineage is by `assetId`,** never by title or local id, so renames and moves keep it (see
  [moving items between workspaces](/features/moving-items-between-workspaces/)).

## Decisions

- **An export always creates a new item linked to its source:** a burned-in blur or cover removes
  information for good, and a replace would leave the cursor track and the session, both keyed to
  the original's content, pointing at a file that no longer matches them. The cost is one extra
  file in the vault per export; the original is the asset of record and cleanup is the user's.
  _Rejected:_ offering "replace" next to "duplicate" (one click turns a reversible edit into an
  irreversible one, and a warning does not fix that), replacing but keeping a hidden backup (doubles
  storage and hides the file the user most needs), and overwriting in place to regenerate from the
  session (the session references pixels that would be gone). _Reopen when:_ storage pressure
  becomes a real user complaint (then design a "keep only the latest export" cleanup that still
  never touches the original), or a destination needs publish-in-place (a cloud-side operation on
  the export that must still not overwrite the local original).
- **"Are the edits in a file?" is a stamp compared for equality:** an export's `createdAt` is the
  moment its encode started, and the session is saved right after, so a date comparison always
  made the session look newer than the export it just produced. _Rejected:_ comparing the session's
  save time with the exports' creation dates.

## Gotchas

- Sessions written before the stamp existed have no `exportedSavedAt`, so such a recording reads
  "Latest edits not exported" until its next export. Nothing recorded that it ever was.
- Whether an export exists is decided by the list, not by the stamp. Deleting the only export
  returns the badge to "not exported" however recent the stamp is.
- A source with exports can be deleted; its exports become a family with no master and keep
  working.
- The library player streams the original from the vault and never shows the edits. That is the
  rule working: press play and the original is still whole.
- Cloud upload and thumbnails of the original still contain whatever the user later redacted in an
  export. The original is the original.
- Several exports of one recording have the same title unless the preset or destination changes
  it, and editing an export yields a title with two suffixes. Which export is "current" is not
  defined; the family list orders them by date.
