---
title: Library filter chips
description: How the Library narrows, sorts and shows captures with type, location and tag chips, search and two layouts.
lastVerified: 2026-12-29
paths:
  - apps/kaipu-record/src/renderer/src/pages/library
  - apps/kaipu-record/src/renderer/src/features/library/library-filters.ts
  - apps/kaipu-record/src/renderer/src/features/library/library-view-memory.ts
  - apps/kaipu-record/src/renderer/src/features/library/hooks/use-library-filters.ts
  - apps/kaipu-record/src/renderer/src/features/library/hooks/use-remembered-scroll.ts
  - apps/kaipu-record/src/renderer/src/features/library/components/filter-chip.tsx
  - apps/kaipu-record/src/renderer/src/features/library/components/sort-menu.tsx
  - apps/kaipu-record/src/renderer/src/features/library/components/video-card.tsx
  - apps/kaipu-record/src/renderer/src/features/library/components/video-row.tsx
---

## What it does

The Library shows the active workspace's captures and lets the user narrow them by type, location,
tags and text, sort them, and switch between a grid and a list. Every chip says how many items a
click would show. Opening an item and coming back keeps the same view and scroll position.

## How it works

1. Type chips are All, Recordings and Screenshots; GIFs count as recordings. Location chips are All,
   Local and Cloud. Each group picks one value, and an item with both copies matches both Local and
   Cloud. A Favourites chip toggles only starred items; the star badge on a card and the item menu
   toggle write the sidecar ([library sweep](/features/library-sweep/)).
2. Tag chips list every tag some item carries, most used first. Several can be picked, and an item
   must carry all of them. A button beside them opens the tag panel ([library tags](/features/library-tags/)).
3. Search matches the title or a tag name, with or without a leading `#`. Groups combine with AND.
4. Sort is Newest (default), Oldest or Largest. All filtering and sorting is a pure function in
   `library-filters.ts` over the one merged list, in the renderer.
5. A summary line reads "shown of total" with the names of the active filters and "Clear filters",
   which resets chips and search but keeps sort and layout.
6. Sync re-lists the folder and forces a check of the cached cloud catalog. Select mode checks items
   to [move them to another workspace](/features/moving-items-between-workspaces/), and the selection
   clears when the search, a chip or the sort changes.
7. A grid card shows the thumbnail, duration, master, kind, capture or destination marks, title,
   location, edit state and up to three tags. Size and duration appear on hover. Tags, Edit, Export a
   copy, Move and Delete appear on hover or focus. A row in list view shows the size without hover.
8. A copy that finished in the background leads the grid as a "Ready to upload" card. With no items
   the page offers to record; with no match it offers "Clear filters"; when the folder cannot be read
   and nothing can be listed it offers Retry, otherwise a banner.

## Decisions

- **Type and location chips are always shown, and an empty one is dimmed, not removed or disabled:**
  the user learns the filter exists, Cloud included. _Rejected:_ hiding chips with no items.
  _Reopen when:_ not stated.
- **A chip's count ignores its own group's selection:** picking "Recordings" never turns
  "Screenshots" into 0, so a 0 means nothing is there under the other filters. Tags combine with AND,
  so a tag counts over the current result. _Rejected:_ library-wide totals. _Reopen when:_ not stated.
- **Several tags narrow with AND:** each added tag makes the list smaller. _Rejected:_ matching any
  picked tag. _Reopen when:_ not stated.
- **Location is two overlapping chips, not one storage state:** an item can be local and in the cloud
  at once. _Rejected:_ a single exclusive storage value. _Reopen when:_ not stated.
- **The view (chips, search, sort, layout, scroll) is kept in memory per workspace:** the page
  unmounts when an item opens, and another workspace has other tags. _Rejected:_ saving it to disk
  (a filter that survives a restart can look like lost files), URL parameters and a store library.
  _Reopen when:_ users want filters to survive a restart, or the page stays mounted behind an item.

## Gotchas

- The upload-arrow button on a card is "Export a copy", not a cloud upload.
- (Not built) Cloud upload from the Library. The Cloud chip counts only what the cached catalog
  already holds, and a cloud-only item cannot be edited, moved or deleted here.
- A picked tag that no item carries any more is ignored, so it cannot hide everything with no chip
  left to unpick.
- The Favourites chip is not gated by `library-sweep`; its count ignores its own selection like the
  other chips.
- Scroll is restored only after the list and the tags have loaded. Restoring or recording earlier
  lets the browser's clamp on an empty list overwrite the saved position.
- The view memory is module-level, so a test that renders the Library must call
  `forgetLibraryViews()` afterwards or its state leaks into the next test.
- Items that are not downloaded, not in the library yet or still copying exist only in a shared
  library ([synced workspaces](/features/synced-workspaces/)).
