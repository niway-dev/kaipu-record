---
title: Image editor canvas and Inspect
description: How the image editor holds images and annotations on one canvas, what a save writes beside the flattened PNG, how redaction and reopen work, and how the Inspect tools read pixels.
lastVerified: 2026-12-28
paths:
  - apps/kaipu-record/src/renderer/src/features/screenshots/annotations
  - apps/kaipu-record/src/renderer/src/features/screenshots/canvas
  - apps/kaipu-record/src/renderer/src/features/screenshots/reopen
  - apps/kaipu-record/src/renderer/src/features/screenshots/inspect
  - apps/kaipu-record/src/main/screenshots/screenshot-canvas.ts
  - apps/kaipu-record/src/main/screenshots/screenshot-save.ts
  - apps/kaipu-record/src/renderer/src/pages/screenshot-editor
  - apps/kaipu-record/src/shared/types/screenshot-canvas.ts
---

## What it does

The image editor is a canvas: more images can go around the capture and annotations can fall outside any image. Copy
and Save export only the content box. A saved shot keeps an always-valid flattened PNG plus an editable document, so
it reopens with its layers. Inspect is a mode of the same editor (loupe, colours, ruler, step counter); see
[Image editor Inspect](/backlog/image-editor-inspect/) and the
[canvas and Inspect spec](/specs/2026-11-11-image-editor-canvas-and-inspect-design/).

## How it works

1. The document lists images and annotations in world units (one unit is one source pixel of the base at scale 1).
   The base moves, resizes and crops (`basePlacement`, `baseCrop`, `baseRadius`); editor geometry stays normalised
   to it, and only `canvas-doc.ts` converts.
2. Copy, Save, PDF and Export render the content box (item bounds plus beautify padding); a manual export frame,
   which is the crop tool, overrides it. After a crop, readers wait on `settled`.
3. A save writes the PNG (`screenshot-save.ts`), then `writeCanvas` writes assets, deletes superseded ones and
   writes the document last; on failure both are cleared and the PNG stands.
4. With nothing to send, a canvas editor has main clear the document; a flag-off editor never clears one unread.
5. Redaction replaces pixels in the stored asset of every image it overlaps and stays as a locked item that draws
   nothing after reopen. It follows the base, or the added image its centre is on.
6. Reopen is `loaded`, `absent` (a plain shot) or `unreadable`, which opens the PNG as one image
   (`reopen/canvas-load.ts`). An I/O failure or unreadable base keeps the stored document.
7. Leaving is guarded by a predicate over refs, asked inside `navigate()`; a workspace switch flushes the save
   first. On close or quit, main holds until the renderer flushes every editor or four seconds pass (hide-to-tray
   skips this). `beforeunload` is a fallback: it cannot await and must not call `preventDefault`.
8. Inspect decodes each image once into a pixel buffer and reads only what the export keeps.

## Modes & flags

| Flag            | Default                     | Precedence & scope                                                      | What changes when ON                        | Retire when               |
| --------------- | --------------------------- | ----------------------------------------------------------------------- | ------------------------------------------- | ------------------------- |
| `image-canvas`  | macOS on, Windows/Linux off | Developer-page pin or `KAIPU_FLAG_OVERRIDES`; no remote switch on macOS | The editor is a canvas and saves a document | Windows and Linux ship it |
| `image-inspect` | macOS on, Windows/Linux off | Same; see [defaults](/desktop/analytics-and-flags/)                     | The Inspect mode and its keys exist         | Windows and Linux ship it |

## Contracts

- **The flattened `<id>.png` is always valid.** An unreadable or unsupported document or asset opens the PNG as one
  image. An older build shows the right picture; saving there drops the layers.
- **Three artifacts, all vault companions:** `<id>.png`, `.kaipu/<id>.canvas.json` (with `schemaVersion`) and
  `.kaipu/<id>.assets/`. Rename, move and delete carry them.
- **The loader reads versions 1, 2 and 3.** Every save writes 3 (`CANVAS_DOC_VERSION`); a version 3 base must use a
  uniform resize or the document is unreadable.
- **Redaction:** `solid` fills RGB(26, 26, 26). Strong blur uses blocks of `max(24, ceil(min(w, h) / 4))` pixels,
  and the tool says only solid hides for certain. Canvas mode has no light gaussian. A redaction over a rounded
  corner clips to the base radius.
- **The quiet capture path writes only a PNG** ([capture flow](/features/screenshot-capture-flow/)).
- **Inspect:** keys need focus guards (`inspect-keys.ts`); a step number is derived from position.

## Decisions

- **The flattened PNG is the fallback, written first; then assets, then the document:** a crash or an unreadable
  document still leaves the right picture, and a reader that sees the document sees its assets. _Rejected:_
  flatten-only, which leaves nothing movable after a save. _Reopen when:_ cloud sync of editable items is
  scheduled, since the document needs its own transport.
- **World units on disk, base-normalised inside the editor:** the disk format must stay readable and not depend on
  the anchor image. _Rejected:_ world units inside the editor, which changes `handles.ts`, `crop.ts` and
  `compositor.ts` for no visible gain.
- **Version 3 on every save, even without a crop:** the file version does not depend on content. _Rejected:_
  version 2 unless a crop is used. _Reopen when:_ a third breaking change lands within the first four versions, or
  an additive version an older build would misread instead of falling back.
- **The export is the content box; gaps stay transparent for `none`:** the owner reversed an earlier neutral white
  after testing; a White swatch covers apps that flatten alpha to black. _Reopen when:_ black-flattened exports
  become a common complaint.
- **Redaction is destructive at save:** baked into every image it overlaps, with no undo after saving. _Rejected:_
  saving redacted shots flattened only, which loses the layout.
- **No canvas library:** an SVG layer and a Canvas 2D compositor already select, draw and export every kind.
  _Rejected:_ Konva, Fabric and tldraw, and a separate board editor (two scene models).
- **Inspect lives in the shared editor, never in the capture overlay:** it works for a fresh capture, a paste and a
  Library reopen. _Rejected:_ Inspect on the live screen, which needs a frozen backdrop.
- **The ruler measures a pixel run, not an element:** it scans from the starting pixel within a tolerance
  (`DEFAULT_TOLERANCE` 10). _Rejected:_ element detection by text recognition or rectangles, which needs a native
  engine per platform and is blind to borderless containers. _Reopen when:_ owner QA finds the run wrong more often than
  right; add multi-line edge analysis first.
- **One colour conversion to sRGB, in Chromium's decode:** the buffer is read as `srgb` from a `willReadFrequently`
  canvas, because a `display-p3` buffer was off by 3 units on `#00ff00`. The embedded profile is the monitor's, so
  neither sRGB nor P3 is assumed, and a colour the monitor cannot show reads as what it showed. Out-of-gamut marks
  and "as captured" come from decoding a tile again. _Reopen when:_ the colour fixtures cannot pass in the shipped
  Electron.
- **Image pixels, not points; every distinct colour, not a palette:** no reliable scale exists for pasted or zoomed
  content, and the panel needs where each colour is used. _Rejected:_ logical units and palette libraries (Color
  Thief, node-vibrant). One buffer costs about 81 MiB at 6K; a GPU canvas kept 160 to 210 MiB more in the GPU
  process, which `willReadFrequently` avoids.
- **The close flush runs one request at a time, and the editor saves until nothing is unwritten:** a second close
  or quit joins the one in flight, and a quit among them is the single continuation, so two saves never race and
  teardown runs once. Cancelling a quit at the recording or export warning drops that continuation. An edit made
  during a save is saved again; the main-process deadline is the only bound. The updater's Restart joins the same
  flush, then quits with the flag set, so `quitAndInstall` is never held and re-issued as a plain `app.quit()`.
  _Rejected:_ a flush per caller (saves racing) and `beforeunload` alone (it cannot await). _Reopen when:_ a
  renderer other than the editors needs to hold a close.
- **A stored document older than its flat image reads as absent:** a flag-off save leaves an existing document on
  disk, so a PNG written more than two seconds after it means a classic editor changed the pixels, and the flat PNG
  opens. The next canvas save replaces the stale document and assets. Rename keeps the document's modified time; a
  move across volumes keeps the gap to the image, so fresh stays fresh and stale stays stale. _Rejected:_ deleting
  the document on a flag-off save (an editor that never read it must not wipe its layers). _Reopen when:_ the
  flag-off editor is removed.

## Gotchas

- **(Not built)** Per-save asset ids: a crash between assets and document can leave the old one over newer pixels.
- **Not confirmed on a packaged build:** the updater's Restart installing through the close handshake.
- **(Not built)** Cloud sync of the document: a downloaded shot is flat. See
  [re-editable screenshots](/backlog/screenshot-scene-doc/) and [text recognition](/backlog/image-editor-text-recognition/).
- **Colors counts hidden pixels** under an added image or an unlocked redaction; readout, loupe and ruler treat
  them as nothing. A pixel run stops at labels, icons and gradients.
- Non-goals: guides, grids, snapping, contrast checks and palette export.
