---
title: Library Vault
description: The local-first storage model — media files in a user folder, sidecars under .kaipu, identity, deletion, maintenance mode and the kaipu-media protocol.
lastVerified: 2026-12-28
paths:
  - apps/kaipu-record/src/main/library
  - apps/kaipu-record/src/main/media-protocol.ts
  - apps/kaipu-record/src/main/cloud/catalog-cache.ts
  - apps/kaipu-record/src/shared/media-url.ts
  - apps/kaipu-record/src/shared/types/library-storage.ts
  - apps/kaipu-record/src/shared/types/library-reconcile.ts
---

## What it does

Recordings, screenshots and GIFs are ordinary files in the active workspace's folder (default
`<videos>/Kaipu Record`); there is no database. Kaipu keeps each item's metadata beside it in a
hidden `.kaipu/` folder. You can read, copy and back up the folder without the app.

## How it works

1. The local id is the file name without extension. Media is `.mp4`, `.webm`, `.mov`, `.m4v`, `.png`
   or `.gif`. Companions share the stem: record `<id>.json`, thumbnail, cursor track, edit session and
   assets, canvas document, text cache, transcript and webcam track.
2. `currentVault()` builds a `LibraryVault` bound to the active workspace
   ([workspaces](/features/workspaces/)). A folder inside a sync provider is a _synced_ vault
   ([synced workspaces](/features/synced-workspaces/)).
3. Playback and thumbnails go through `kaipu-media://<recording|screenshot|thumb|webcam>/<id>`, with
   Range support. URLs are built by `mediaUrl()` and are valid for the current id and workspace only.
4. Naming, rename-by-identity and file placement: [library file names](/features/library-file-names/).

### Identity and sidecar v2

`assetId` (a UUID in the record) is the stable identity: the cloud catalog, routes, tags and export
provenance (`derivedFromAssetId`) key on it. The content hash is computed on demand, never by
`list()`, and is valid only while the file stats recorded with it still match. A plain vault mints a
missing identity on first read (in memory only if the folder is read-only). A synced vault never does:
the newer record may still be downloading.

### Delete and remove the local copy

`remove` deletes the media and every companion. "Remove local download" deletes only the media and
marks the record `localRemovedAt`, leaving a cloud-only item. It is refused without a matching cloud
copy and hash, or with an edit project or a webcam track (neither is uploaded). The cloud catalog is
cached per account in `cloud/<userId>/` of the active [server's folder](/features/server-profiles/); a failed refresh never clears it.

### Check and fix files

A read-only scan finds drift between files and records; "Fix all" runs on request, skips what the user
unticked, and writes a report to `.kaipu/reconcile/`. Records and companions with no media move to
`.kaipu/orphans/<run>/` with a manifest; nothing is deleted.

| Findings                                                                                         | Fix all                          |
| ------------------------------------------------------------------------------------------------ | -------------------------------- |
| `stale-auto-title`, `untitled-legacy`, `name-mismatch`                                           | retitle and rename               |
| `missing-sidecar` (plain), `missing-identity` (synced)                                           | adopt the file, or mint          |
| `missing-media`, `orphan-companion`                                                              | orphan, or keep as cloud-only    |
| `stem-conflict`, `shared-companion`, `duplicate-identity`, `unreadable-record`, `not-recognized` | listed, never changed            |
| `unreadable-orphan-run`                                                                          | listed; blocks the whole fix run |

Any fix that mints an identity in a synced vault starts unticked, and is skipped if one arrived since
the scan.

## Contracts

- **Every vault entry point takes a lease** (`vaultActivity`, the `scopedAdmitted` IPC wrapper). During
  maintenance it is refused with `MaintenanceError`, never queued. "Fix all" will not start while
  recording or exporting. The gate is per process, and `LibraryVault` methods never take it.
- **Ids come from `vault.reserve()`** (or `allocateId()`). On failure call `releaseReservation` or
  `discardCreated`; never `remove(id)`, which deletes whatever holds that name now.
- **Bytes are placed only through `safe-place.ts`**, which never replaces an existing file.
- **A sidecar write never creates a record** for an id that has neither a sidecar nor media.

## Decisions

- **The folder is the database:** media files are the source of truth, so the user owns their library
  and nothing needs migrating to read it ([filesystem-first](/desktop/filesystem-first-monetization)).
  _Rejected:_ an app database or index over the files. _Reopen when:_ a second durable consumer of the
  local id appears, or listing by reading the folder is too slow.
- **Playback uses a privileged custom scheme:** the renderer never gets `file://`, and `<video>` can
  seek. _Rejected:_ file URLs or reading bytes over IPC. _Reopen when:_ a surface needs media the
  scheme cannot serve.
- **A synced vault never deletes media to free space:** deleting there deletes it on every device, so
  Kaipu reveals the file for the provider's "Free up space" command, and the delete dialog warns.
  _Rejected:_ deleting and marking it cloud-only. _Reopen when:_ a provider offers an API to evict a
  local copy.

## Gotchas

- **The id changes on rename:** never persist `LocalRecording.id` or key long-lived state by it; patch
  renderer state by `assetId`. An item open in the video editor keeps its file name.
- **Never concatenate a media URL:** ids can hold `#`, `?` or `%`. `parseMediaUrl` answers 400 to
  `/`, `\` or `..` (the traversal guard), a foreign workspace gets 404, an offloaded file 409.
- **Never cache a `LibraryVault`:** the workspace can change at runtime.
- **An unreadable or invalid record is never written:** the item lists read-only as
  `unreadable:<id>`, and mutations throw `UnreadableRecordError`. Only `ENOENT` means "absent".
- **Delete is best-effort:** a failed companion does not mean the media survived.
- **Windows lock behavior is inferred, not observed:** rename retries, then keeps the old name.
