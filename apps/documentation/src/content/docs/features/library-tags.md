---
title: Library tags
description: How library tags are entities with stable ids, kept in a registry file inside each workspace's vault and reached only through a TagRepository interface.
lastVerified: 2026-12-12
paths:
  - apps/kaipu-record/src/main/library/tag-repository.ts
  - packages/domain/src/constants/tags.ts
  - apps/kaipu-record/src/renderer/src/features/library/tags
  - apps/kaipu-record/src/renderer/src/features/library/hooks/use-tags.ts
---

## What it does

A tag is a named, colored label the user creates and puts on library items. Tags can be created on
their own, renamed, recolored and deleted, and an item can carry several. Renaming or recoloring a
tag changes it everywhere at once. Each workspace has its own set of tags, and filtering the library
by tag is described in [library filter chips](/features/library-filter-chips/).

## How it works

1. A tag is a record in `packages/domain/src/constants/tags.ts`: a UUID v7 `id`, a display `name`,
   a lowercase `slug`, a `color` (a palette name such as "lagoon", never a hex value), creation and
   update times, the device ids that made them (`createdOn`, `updatedOn`) and a `deletedAt`
   tombstone. A name is at most 32 characters and an item carries at most 20 tags.
2. The registry is `<vault>/.kaipu/tags.json`, one per workspace vault, so tags travel with the
   folder. `apps/kaipu-record/src/main/library/tag-repository.ts` writes it atomically and runs
   operations one after another, so two writes never interleave. The id is minted there.
3. A sidecar holds `tagIds` and a cached copy of the names (`tagNames`) so the file stays readable
   by people and other tools. The app never reads that copy back: the registry is the only source.
4. The app reaches tags only through the `TagRepository` interface (list, create, rename, recolor,
   remove, assign). It is wired in `apps/kaipu-record/src/main/library/index.ts`, called over IPC by
   `use-tags.ts`, and has one adapter, the vault file one. Every change re-lists the library in
   every window.
5. Names are unique case-insensitively through the slug: "Demo" and "demo" cannot both exist, and
   the loser gets `TagNameTakenError` carrying the existing id.
6. Deleting a tag sets `deletedAt` and strips the id from every item. A deleted tag is hidden from
   lists and cannot be assigned, but its record stays in the file.
7. The first time a vault has no registry, the old plain-string `tags` on sidecars are imported once
   into tag records and the items are pointed at them. Moving an item between workspaces remaps its
   tags by slug ([moving items between workspaces](/features/moving-items-between-workspaces/)).
8. Syncing tags to the account is designed but not built (Not built); the tombstone and the
   `createdOn` / `updatedOn` fields are the groundwork.

## Decisions

- **A tag is an entity with a UUID, not a name:** a rename or recolor is one registry write and
  touches no item, and an id can be minted offline on any device without a central allocator.
  _Rejected:_ names as identity plus a name-to-color file (smallest change, but a rename stays one
  write per item that holds the tag and cannot be merged across devices), and numeric ids (they need
  a central allocator). _Reopen when:_ tags must be shared between users or teams, because identity
  and permissions change.
- **The registry lives in the vault, not in `userData`:** the vault is the product, so tags travel
  with the folder when it is copied or moved. _Rejected:_ a registry in `userData`, which survives a
  change of vault folder but leaves a copied vault holding ids nobody knows.
- **The app reads tags only through `TagRepository`:** nothing else reads `tags.json`, so a later
  change of storage is one new adapter. The interface lives in the main process, not in
  `packages/domain`.
- **Delete is a tombstone:** keeping the record with `deletedAt` lets a future sync carry the delete
  instead of a stale device bringing the tag back.
- **Color is a palette name:** the palette can be retuned without migrating data, and the renderer
  maps each name to its tokens.
- **Name uniqueness goes through the slug:** two names that differ only in case, spacing or
  punctuation are one tag, so typing `#name` and search stay unambiguous.

## Gotchas

- A registry that is corrupt, from a newer version or unreadable is never overwritten. A copy is
  kept next to it as `tags.json.corrupt-<time>` and every tag write fails with `TagRegistryError`
  until the file is fixed or removed. A missing file is the only case treated as "no tags yet".
- Names are not read from the sidecar cache, so a vault opened without its `tags.json` shows no
  tags on its items, even though the sidecars still list `tagNames`.
- The plain-string `tags` field on a sidecar is read only by the one-time import. An unreadable
  sidecar is skipped by it and keeps its old tags unmigrated.
- Deleting a tag writes the tombstone first and then edits each item, so a crash between the two
  leaves items holding an id the registry no longer lists. The renderer skips such ids.
- A media file named `tags` would collide with the registry, so its record is read-only
  ([library file names](/features/library-file-names/)).
