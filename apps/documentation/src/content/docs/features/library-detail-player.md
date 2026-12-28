---
title: Library detail page and player
description: How one item opens on its own page, plays from local disk over kaipu-media://, and offers its actions.
lastVerified: 2026-12-28
paths:
  - apps/kaipu-record/src/renderer/src/pages/library-detail
  - apps/kaipu-record/src/renderer/src/features/library/components/recording-player.tsx
  - apps/kaipu-record/src/renderer/src/features/library/components/screenshot-viewer.tsx
  - apps/kaipu-record/src/renderer/src/features/library/components/gif-viewer.tsx
  - apps/kaipu-record/src/renderer/src/features/library/components/item-actions-menu.tsx
  - apps/kaipu-record/src/main/media-protocol.ts
  - apps/kaipu-record/src/main/media-range.ts
  - apps/kaipu-record/src/shared/media-url.ts
---

## What it does

Opening a Library item shows the recording, screenshot or GIF on its own page, with its title,
metadata, tags, actions and a side panel. A recording starts playing on arrival, a screenshot can be
zoomed, copied or edited, and a GIF can be dragged out as a real file. The arrows walk the Library in
the order it was showing.

## How it works

1. The route is `/library/:assetId`. The page finds the item in the Library list. The pager follows
   the order the Library passed (filter and sort applied), or the whole Library when there is none.
2. Media loads from `kaipu-media://<kind>/<encoded id>` (`recording`, `screenshot`, `thumb`,
   `webcam`). Main resolves the file in the active workspace and serves byte ranges. It answers 400
   for a bad id, 404 for another workspace or a missing file, 409 for a file a sync provider
   offloaded, and 416 for an impossible range.
3. A recording plays in a `<video>` with the browser's own controls, so there are no custom playback
   shortcuts. A [webcam](/features/webcam/) track is drawn over it. When the media fails to load, the
   player shows "Video unavailable"; images and GIFs have the same kind of panel.
4. A screenshot zooms with `−`, Fit and `+` buttons, with Edit and Copy over the image. An offloaded
   file shows "Not downloaded" instead of a viewer ([synced workspaces](/features/synced-workspaces/)).
5. The header has Edit, Transcribe, Show in Finder or Explorer, Open in the default app, and a menu:
   Copy path, Move to workspace, Remove local download and Delete (which asks first). Clicking the
   title renames it. Tags are edited in place ([library tags](/features/library-tags/)).
6. The side panel has tabs that appear when they apply: Copies (the original and its
   [exports](/features/library-lineage/)), Transcript, Details, Export and Captures. Arrow keys, Home
   and End move between tabs. Escape closes the menu, the info tip and the rename field.
7. A recording over 25 MB shows a "heavy to send" note that opens Export. A recording that just
   finished also shows a "Saved to your Library" notice and, if enabled, a ready card.

## Decisions

- **The item plays on its own detail page:** one click from the grid reaches the video. _Rejected:_ a
  detail page whose Play button opens a separate player page. _Reopen when:_ playback needs different
  behaviour per source (DRM, HLS, other controls).
- **Local media goes through a privileged `kaipu-media://` protocol that handles Range itself:**
  Chromium seeks with range requests. _Rejected:_ `net.fetch(file://…)`, which ignores Range and
  leaves the video stuck after a seek. _Reopen when:_ Electron's file fetch honors Range.
- **Only main turns an id into a path:** the renderer names a kind and an id, encoded once and
  decoded once, and an id containing a separator or `..` is refused. _Rejected:_ file paths in media
  URLs. _Reopen when:_ not stated.
- **The player is keyed by the stable asset id, not the file name:** a rename moves the file, and the
  playback position and paused state carry over. _Rejected:_ restarting the video on rename.
  _Reopen when:_ a rename no longer moves the file.
- **A missing item is listed again once before the page gives up:** navigation right after a
  recording can beat the file into the list. A second miss returns to the Library and logs it.
  _Rejected:_ showing "File not found" at once. _Reopen when:_ finalize guarantees the item is listed
  before navigating.

## Gotchas

- A cloud-only item has no local file, so it has no file actions and no media: a recording's stage
  is empty and a screenshot reads "Image unavailable". There is no cloud streaming.
- (Not built) Cloud upload and share links. The page has neither; a copy leaves it through Export.
- The player does not retry. After "Video unavailable", leave the item and open it again.
- There is no whole-file or blob fallback when the protocol fails.
- Export reads the source with a cross-origin `fetch()`. The scheme needs `corsEnabled` and the
  response must expose `content-range`, or the file cannot be read by range.
- A file with no record or still being copied is read-only: a file still arriving is not played at
  all, since it may be half there.
