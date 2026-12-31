---
title: Synced workspaces
description: A workspace kept in a Google Drive, OneDrive or iCloud folder. The provider's own client syncs it, Kaipu never deletes to free space or downloads behind the user's back, and several Macs can share it.
lastVerified: 2026-12-28
paths:
  - apps/kaipu-record/src/main/workspaces/synced-folder.ts
  - apps/kaipu-record/src/main/workspaces/connections.ts
  - apps/kaipu-record/src/main/workspaces/sync-state.ts
  - apps/kaipu-record/src/main/library/dataless.ts
  - apps/kaipu-record/src/main/library/evicted-download.ts
  - apps/kaipu-record/src/main/library/library-vault.ts
  - apps/kaipu-record/src/main/library/safe-place.ts
  - apps/kaipu-record/src/renderer/src/features/workspaces/synced-library.ts
  - apps/kaipu-record/src/renderer/src/features/library/hooks/use-local-library.ts
---

## What it does

A [workspace](/features/workspaces/) can live in a folder that a cloud provider's desktop client
syncs, with no extra login in Kaipu. Files the provider keeps only in the cloud read "Not
downloaded", and Kaipu does not delete or download them on its own to show or tidy them. Several
Macs can open the same folder as [one shared library](/features/use-one-library-on-several-macs/).

## How it works

1. On macOS, a folder is detected as synced by its path (`~/Library/CloudStorage`, iCloud's
   `Mobile Documents`, the older home-folder roots) or by Drive's xattr on `identity.json`.
2. A synced workspace stages files in userData, places them by `rename` (never a hard link),
   batches `stat` to find evicted files (`SF_DATALESS`), and never reads their media.
3. As a shared library, the Library page re-lists every 15 s and on window focus. A file whose size
   is changing, or first seen under 15 s old, reads "Still copying".
4. Media with no sidecar, plus outside JPG/JPEG or uppercase extensions, is listed read-only as
   "Not in the library yet".
5. "Download" reads the file with `dd` in a killable child, shows a percentage from its allocated
   size, and gives up after 60 s without growth.

## Modes & flags

- **`synced-workspaces`** (off by default) shows provider names and the per-workspace "Cloud folder
  features" switch in Settings → Workspaces.
- **Shared library** needs the flag, that switch (off by default) and a synced folder. It turns on
  polling, outside files, the two read-only states, "Download" and the help panel.
- **Always on in a synced folder**, whatever the flag: the contracts below.

## Contracts

- Never a partial file or a hard link in the folder, and no implicit read of evicted media.
- An evicted file is not streamed, edited, dragged, moved or transcribed until it is local.
- "Remove local copy" reveals the file in Finder and never calls `rm`.
- Delete, and moving an item out, say that the file leaves the cloud on every device.
- A small `.kaipu/` sidecar may be read when evicted, bounded to 5 s, so a stalled provider cannot
  hang a listing.

## Decisions

- **The provider's desktop client is the only transport:** no provider API, OAuth, streaming or
  share links. _Rejected:_ the Drive API (app verification, quotas, a second sync engine, and the
  `drive.file` scope cannot see files added outside Kaipu). _Reopen when:_ Linux or Windows
  machines must join, or users need what the client cannot give (streaming: Kaipu Cloud first).
- **The workspace is the root and a cloud connection is optional:** it is derived from the folder's
  path, kept per Mac under `workspaceConnections` in preferences, never in the folder. _Rejected:_
  an account that owns workspaces, which breaks use without an account. _Reopen when:_ teams need
  a view across workspaces, or a provider stops exposing its folder under those macOS roots.
- **"Could not tell" counts as synced:** a wrong guess costs a copy where a link would do.
  _Rejected:_ assuming a plain folder, which keeps hard links and `.part` files in a provider's
  folder. _Reopen when:_ not stated.
- **Freeing space is the provider's job:** deleting would delete on every device. _Rejected:_ `rm`,
  and evicting from Kaipu, which needs a native helper. _Reopen when:_ such a helper exists.
- **Download is a plain read:** it needs no native code. _Rejected:_ a signed helper calling
  `startDownloadingUbiquitousItem` (about 10x faster in the spike, no byte progress). _Reopen
  when:_ download speed blocks users.
- **No upload state is claimed:** Kaipu cannot read it without native code. _Rejected:_ a helper
  reading `isUploaded`. _Reopen when:_ users need to see upload state inside Kaipu.
- **Other Macs' files are found by polling:** a missed poll is repaired by the next. _Rejected:_
  an FSEvents watcher, whose events coalesce or drop on provider folders. _Reopen when:_ polling
  is too slow or costly (add a watcher or cache unchanged sidecars).
- **A synced workspace never adopts media by itself:** "Check and fix files" skips raw media, and
  offers a missing identity on an existing sidecar unticked. _Rejected:_ automatic adoption, where
  two Macs mint two items for one file. _Reopen when:_ an explicit "Add to library" is built.
- **One Mac edits a project at a time:** the last save wins, or the provider keeps a conflict copy;
  `.kaipu/tags.json` too. _Rejected:_ conflict-safe saves, and a shared database index that sync
  clients corrupt. _Reopen when:_ users lose work editing on two Macs.
- **Adding a folder with `.kaipu/` but no identity asks first:** it may still be syncing, so the
  user chooses "Wait" or to use the folder. _Rejected:_ silently minting an identity. _Reopen
  when:_ second Macs often hit the race in the first gotcha.

## Gotchas

- A second Mac that adds the folder before `.kaipu/` arrives cannot tell it from a new one and
  writes a fresh identity. Wait until the provider shows the folder as synced.
- Adding a second path to an already registered, reachable workspace counts as a copy and
  **rewrites `identity.json` with a new id**, even inside a shared cloud folder.
- iCloud's "Desktop & Documents" is not detected, so `~/Documents` there gets none of the safety
  rules. A custom mount found only by xattr gets no connection switch and no "asks first".
- Detection is macOS only: elsewhere every folder is treated as plain.
- A download can wait behind the provider's running upload and end as stalled.
- Polling runs only while the Library page is open (the detail page only while its item is still
  copying).
- With the shared library off, outside files are hidden from the list but still counted in the
  workspace switcher.
