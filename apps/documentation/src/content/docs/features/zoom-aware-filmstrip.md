---
title: Zoom-aware filmstrip
description: How Clips and Webcam thumbnails follow timeline zoom, how frames are stored and decoded, and where the measurements live.
lastVerified: 2026-12-11
paths:
  - apps/kaipu-record/src/renderer/src/features/video-editor/filmstrip-controller.ts
  - apps/kaipu-record/src/renderer/src/features/video-editor/filmstrip-store.ts
  - apps/kaipu-record/src/renderer/src/features/video-editor/filmstrip-worker.ts
  - apps/kaipu-record/src/renderer/src/features/video-editor/filmstrip-mediabunny.ts
  - apps/kaipu-record/src/renderer/src/features/video-editor/filmstrip-lanes.ts
  - apps/kaipu-record/src/shared/analytics.ts
---

## What it does

When the editor timeline is zoomed, the Clips and Webcam lanes show more thumbnails, each taken
from inside the span the tile covers. Frames are decoded on demand for the visible range when the
view stops moving, and kept so scrolling back is instant. Thumbnails show raw source footage,
without editor effects. Measurements and reproduction fixtures live in
[the verification doc](/testing/zoom-aware-filmstrip-verification/).

## How it works

1. `filmstrip-lanes.ts` maps each visible lane and joined recording to its media file. Webcam time
   is source time minus its start offset.
2. `filmstrip-controller.ts` waits 120 ms after scrolling or zooming stops, then requests every
   file's visible tiles before any background margin. Fit zoom adds no worker frames: the opening
   24-frame strip covers it. Playback, MP4 and GIF exports, and still captures pause the controller
   and drop the frames of requests that were running. Hidden lanes supply no targets.
3. One worker decodes one job at a time with mediabunny's `CanvasSink`, keeps one file open at a
   time, and yields between frames. A newer request cancels the older one. The first file's index
   opens when the editor opens, which decodes nothing.
4. `filmstrip-store.ts` keeps frames per media file, keyed by their true timestamp, and publishes in
   150 ms batches. Unmounting an editor ends its worker, but stored frames survive until a workspace
   change or eviction, so reopening can reuse them.
5. A tile is correct when its frame comes from inside the tile's own time span. A tile with no frame
   of its own shows the latest frame at or before it, which is what playback shows there.

## Modes & flags

| Flag / Mode      | Default       | Precedence & scope                            | What changes when ON                                     | Retire when                                                  |
| ---------------- | ------------- | --------------------------------------------- | -------------------------------------------------------- | ------------------------------------------------------------ |
| `zoom-filmstrip` | on everywhere | Platform default in `src/shared/analytics.ts` | Tiles follow timeline zoom; OFF keeps the 24-frame strip | A tester confirms Windows and Linux, then the old strip goes |

## Contracts

- **Budgets are enforced:** 48 MiB of thumbnail bytes across all files with least recently used file
  evicted first, one file open at a time, closed after 10 s idle, and a read cache of 8 MiB instead of
  mediabunny's 64 MiB default. Frames are 160 px wide JPEGs, decoded at most 60 per second.
- **Cuts, moves and joins never invalidate a frame:** the store is keyed by the file's own time.
- **A tile never shows a revoked URL:** a replacement that cannot be decoded shows the opening frame,
  and each eviction keeps its URL for two seconds. Workspace changes revoke immediately.

## Decisions

- **Store by true timestamp and ask only for slots with no frame:** zoom changes how many frames are
  wanted, not what a frame is. Slot steps are 0.25 s times a power of two, so frames from one zoom
  fill the slots of every coarser zoom. _Rejected:_ per-zoom caches. _Reopen when:_ a zoom level needs
  frames the power-of-two slots cannot express.
- **Keyframe first:** a slot is filled by the single key packet inside it when there is one;
  otherwise the decoder starts at the previous keyframe, and only if that is 300 packets or fewer.
  Above that the slot is skipped and the tile keeps the nearest frame. _Rejected:_ exact-frame
  decoding for every tile (decode cost grows with the GOP). _Reopen when:_ real files trip the cap.
- **Decoder choice is the measured default, hardware, in a worker with pacing:** only a software
  decoder terminates its worker when idle, because it keeps about 290 MB in the GPU process.
  With no hardware decoder for the file, the system chooses (`filmstripAcceleration`):
  `prefer-hardware` is not a hint, and Chromium refused every zoomed tile on a Linux machine without
  one. That fallback does not terminate the worker when idle. _Reopen when:_ its memory is a problem.
- **A tile the worker reported empty is judged by overlap, not containment:** the planner's slot and
  the tile's span are the same interval computed with different float arithmetic, and the last slot
  is clamped to the file's end. A neighbouring slot only touches the tile.
- **A failed request blacklists its file until a workspace reset:** a retry storm on a corrupt file
  costs more than falling back to the 24-frame strip for the session. A request that sends nothing
  for 10 s is abandoned with a new worker, and two hangs in a row give up. The 10 s and two-hang
  limits were chosen, not measured on slow Mac decodes. _Reopen when:_ real files trip them.
- **The Webcam duration before its legacy strip lands is an upper bound:** the page knows the screen
  length minus the offset, not the webcam file's length. Slots past its real end come back as empty
  spans and the duration is corrected once.

## Gotchas

- **Tiles with no frame were asked for again forever** (a tile shorter than one frame interval, or a
  still stretch of a variable-rate file). The engine now reports `noFrameSpans`, the store keeps them
  as `emptySpans`, and the planner skips covered slots.
- **`data-filmstrip-own` is true only when the tile shows a frame of its own time.** A stand-in is not
  own time. Verify scenarios and the UI catalog read it.
- **A clip that starts before the file** (a webcam with a start offset) must not plan slots below 0.
- **`FilmstripTiles` compares only the count and the first and last tile;** the strip re-renders on
  every scroll frame, and those three fully determine the tiles.
- **The Mac mini verifier re-run on the hardened build is pending.** A miss of the 500 ms latency
  target or a worse scroll p95 there is the signal to put the default back to off.
