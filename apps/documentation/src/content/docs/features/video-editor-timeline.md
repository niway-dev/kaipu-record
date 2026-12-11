---
title: Video editor timeline
description: How the editor timeline hides lanes, floats images over the Clips sequence, and joins several recordings on one source axis.
lastVerified: 2026-12-11
paths:
  - apps/kaipu-record/src/renderer/src/features/video-editor/tracks.ts
  - apps/kaipu-record/src/renderer/src/features/video-editor/media.ts
  - apps/kaipu-record/src/renderer/src/features/video-editor/timeline.ts
  - apps/kaipu-record/src/renderer/src/features/video-editor/source-axis.ts
  - apps/kaipu-record/src/renderer/src/features/video-editor/scene.ts
  - apps/kaipu-record/src/shared/editor-settings.ts
---

## What it does

The editor timeline has one Clips section and a set of typed lanes (Audio, Webcam, Zooms, Privacy,
annotations). A Tracks popover hides lanes the user does not need, which frees height for the
preview. Library images can be added to Clips either in the sequence or floating above it, and
other recordings can be joined to the opened one, so one editing session can span several takes.

## How it works

1. A lane's visibility is view state stored per user as `editor.hiddenTracks`. The preview, the
   export plan, the GIF plan and the session never read it. It can change one export input only:
   the preview width, which scales annotation strokes the same way resizing the window does.
2. `availableTracks` lists what this take can show (Webcam only if a camera was recorded, cursor
   activity only if there is a cursor track). The Tracks trigger counts shown over available.
3. Clips has two kinds of level. The bottom level is the sequence, `scene.items`, end to end with no
   gaps. Upper levels hold floating images that never push anything.
4. A floating item stores its start as a second of the footage under it, not a timeline time. Its
   timeline start comes from the clip whose source range holds that second, and it then plays on
   across later cuts. Its box is placed in the output frame like the webcam layer, with a stored
   stacking order.
5. Timeline rows are computed: an item goes to a higher row only when it overlaps one below it.
   The stored `z` decides which of two overlapping items is in front.
6. Joined recordings live on one shared source axis. The opened recording keeps its own range
   starting at 0, and each join gets a stored offset. Clips, zooms, privacy, mutes, webcam
   segments and anchors stay plain numbers on that axis.
7. Only media readers translate: the video element, the export decoder, cursor and click data and
   the webcam file ask one pure function in `source-axis.ts` (`resolveAt`) which recording an axis time falls in and
   the local second inside it. Preview and export share it.

## Modes & flags

| Flag / Mode       | Default                    | Precedence & scope                            | What changes when ON                            | Retire when                                        |
| ----------------- | -------------------------- | --------------------------------------------- | ----------------------------------------------- | -------------------------------------------------- |
| `timeline-levels` | on in macOS, off elsewhere | Platform default in `src/shared/analytics.ts` | Floating images and levels in the Clips section | Windows and Linux graduate, then the old path goes |

## Contracts

- **Hiding a lane never changes what is exported.** The checkbox is safe to flip without reading
  anything; a destructive "remove from the export" would be a separate undoable edit.
- **Clips is the only lane that cannot be hidden.** An unknown stored key is drawn, never hidden,
  because a lane with no popover row could not be turned back on.
- **A selection is never invisible.** Selecting an item on a hidden lane shows that lane first.
- **A session holding a join is written as version 2.** Older builds reject it and open the
  recording fresh instead of playing one recording's seconds against another's file. A scene
  without a join stays version 1, byte for byte.

## Decisions

- **Lane visibility is per user, not per recording:** the reason is screen space, a property of the
  user's window. _Rejected:_ `removedTracks` that hides edits from the export (a checkbox becomes a
  destructive edit), and persisting it in the session. _Reopen when:_ users want per-recording lane
  sets, or a new lane argues to start hidden, which needs a stored map of lanes the user has seen.
- **Cursor activity is a child of Zooms:** its marks draw inside the Zooms lane, and the child
  checkbox is disabled, not changed, while Zooms is hidden, so its stored value survives.
- **Added media lives inside Clips, not in separate overlay lanes:** an image is the same kind of
  object as a clip. _Rejected:_ every level free in the Premiere and Resolve model (joining means
  moving the recording by hand and an accidental drag leaves empty video), and timeline-anchored
  floating items (an insert before the recording moves every floating item over a different
  moment). _Reopen when:_ the owner wants empty time, which becomes an explicit background block, not
  free positioning.
- **A floating item is anchored to a second of the recording, not to a sequence offset:** trimming
  the head of a clip changes what the same offset points at; a second of the recording does not
  move. A cut under the item's start hides the whole item, unlike zooms. _Reopen when:_ users want
  an item pinned to an output time across cuts.
- **Rows are computed and stacking is stored:** packing by row would change which image is in front
  when an unrelated item is shortened. _Rejected:_ the row as the stacking order.
- **One shared source axis per scene, with a fixed range per recording:** a recording id threaded
  through every zoom, region, mute and segment would need a filter in every hook, lane and export
  step, and one missed filter puts a zoom on the wrong recording silently. The new offset is the
  first multiple of 3600 seconds at least 60 seconds after the last range ends, so a cut from one
  recording's last second to the next never looks continuous. Stored offsets never move.
  _Rejected:_ one scene per recording stitched at playback, and offsets packed end to end. _Reopen
  when:_ a feature needs one span over two recordings at once, or other tools read session files in
  local seconds.
- **Each join is its own range and a joined recording is referenced by its Library `assetId`:** the
  same recording added twice gets independent zooms and privacy, and the id survives renames.

## Gotchas

- Only floating **images** are built. Floating videos, a crossfade between sequence items and mixed
  sound from joined videos are not; do not document them as behaviour.
- The export's annotation stroke scale follows the live preview width, so a hidden lane that grows
  the preview changes stroke widths. A follow-up to make it independent is tracked in Linear.
- The transcript projection does not yet apply a joined recording's axis offset.
