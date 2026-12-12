---
title: Image editor canvas and Inspect
description: How the image editor holds images and annotations on one canvas, what a save writes beside the flattened PNG, how redaction and reopen work, and how the Inspect tools read pixels.
lastVerified: 2026-12-11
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

The image editor is a canvas: the capture sits on a surface where more images can be added and
annotations can fall outside any image. Copy and Save export only the box around the content. A
saved shot keeps its flattened PNG, which is always valid, plus an editable document, so a reopened
shot still has its layers. Inspect is a mode of the same editor (loupe, colour readout, ruler, Colors
panel, step counter); its behaviour is in [Image editor Inspect](/backlog/image-editor-inspect/). The
design is in the [canvas and Inspect spec](/specs/2026-11-11-image-editor-canvas-and-inspect-design/).

## How it works

1. The document lists items, images and annotations, in world units: one unit is one source pixel of
   the base image at scale 1. The base can be moved, resized and cropped (`basePlacement`,
   `baseCrop`, `baseRadius`). Add image (a capture or a Library item) and paste add more images.
2. Inside the editor, geometry stays normalised to the base; `canvas-doc.ts` converts to world units
   on write and back on read, the only place that does.
3. Copy, Save, PDF and Export render the content box: the union of item bounds plus the beautify
   padding. A manual export frame overrides it; the crop tool is that frame. Gaps are transparent
   for background `none`; a White swatch covers apps that flatten alpha to black. After a crop,
   readers of the scene wait on `settled`, so a save never exports the scene from before the crop.
4. A save writes the PNG first (`screenshot-save.ts`), then `writeCanvas` writes the assets, deletes
   superseded ones and writes the document last. On failure both are cleared and the flat PNG stands.
5. A canvas editor with no payload to send asks main to clear the stored document. A flag-off editor
   sends nothing and never clears a document it did not read.
6. Redaction is destructive at save: the pixels are replaced in the stored asset of every image it
   overlaps. The item stays as a locked redaction with its saved time and draws nothing after reopen.
   It follows the base when the base moves; one whose centre is on an added image belongs to it.
7. Reopen has three outcomes (`reopen/canvas-load.ts`): `loaded`, `absent` (a plain shot) and
   `unreadable`, which opens the PNG as one image. An I/O failure sets `keepStored`; an unreadable
   base keeps the stored document too, since it may be intact.
8. Leaving is guarded by a predicate over refs, not a render-time boolean: the router asks it inside
   `navigate()`, before React renders a saved shot as clean, and a moved crop window lives only in a ref.
   A workspace switch flushes the save first. Closing the window or quitting goes through a close
   handshake: main holds `close` (and `before-quit`), asks the renderer to flush every registered editor
   (the switch's flushers, so an open crop is committed first), and releases it once the renderer
   answers or after four seconds. A close that only hides the window to the tray skips it. `beforeunload`
   still fires the same flush as a fallback, but it cannot await and must not call `preventDefault`
   (the browser's own prompt).
9. Inspect decodes each image once into a pixel buffer in the renderer. It reads only what the export
   keeps, so pixels outside the export frame read as nothing.

## Modes & flags

| Flag            | Default                     | Precedence & scope                                                      | What changes when ON                        | Retire when               |
| --------------- | --------------------------- | ----------------------------------------------------------------------- | ------------------------------------------- | ------------------------- |
| `image-canvas`  | macOS on, Windows/Linux off | Developer-page pin or `KAIPU_FLAG_OVERRIDES`; no remote switch on macOS | The editor is a canvas and saves a document | Windows and Linux ship it |
| `image-inspect` | macOS on, Windows/Linux off | Same as `image-canvas`                                                  | The Inspect mode and its keys exist         | Windows and Linux ship it |

Defaults per platform: [analytics and flags](/desktop/analytics-and-flags/).

## Contracts

- **The flattened `<id>.png` is always valid.** An unreadable or unsupported document or asset opens
  the PNG as one image. A build older than the document's version shows the right picture; saving
  there drops the layers.
- **Three artifacts, all vault companions:** `<id>.png`, `.kaipu/<id>.canvas.json` (with
  `schemaVersion`) and `.kaipu/<id>.assets/`. Rename, move and delete carry them.
- **The loader reads versions 1, 2 and 3.** Every save writes 3 (`CANVAS_DOC_VERSION`); a version 3
  base must use a uniform resize or the document is unreadable.
- **Redaction:** `solid` fills RGB(26, 26, 26). Strong blur uses blocks of `max(24, ceil(min(w, h) / 4))`
  pixels, and the tool says only solid hides for certain. The light gaussian is not offered in canvas
  mode. A redaction over a rounded corner clips to the base radius.
- **The quiet capture path writes only a PNG** ([capture flow](/features/screenshot-capture-flow/)).
- **Inspect:** keys need focus guards (`inspect-keys.ts`); a step number is derived from position.

## Decisions

- **The flattened PNG is the fallback, written first; then assets, then the document:** a crash or an
  unreadable document still leaves the right picture, and a reader that sees the document sees its assets. _Rejected:_ flatten-only, which leaves nothing movable after a save.
  _Reopen when:_ cloud sync of editable items is scheduled, since the document needs its own transport.
- **World units on disk, base-normalised inside the editor:** the disk format must stay readable and
  not depend on the anchor image. _Rejected:_ world units inside the editor, which changes
  `handles.ts`, `crop.ts` and `compositor.ts` for no visible gain.
- **Version 3 on every save, even without a crop:** the file version does not depend on content.
  _Rejected:_ version 2 unless a crop is used. _Reopen when:_ a third breaking change lands within the
  first four versions, or an additive version an older build would misread instead of falling back.
- **The export is the content box; gaps stay transparent for `none`:** the owner reversed an earlier
  neutral white after testing. _Reopen when:_ exports flattened to black become a common complaint.
- **Redaction is destructive at save:** baked into every image it overlaps, with no undo after saving.
  _Rejected:_ saving redacted shots flattened only, which loses the layout.
- **No canvas library:** an SVG layer and a Canvas 2D compositor already select, draw and export every
  kind. _Rejected:_ Konva, Fabric and tldraw, and a separate board editor (two scene models).
- **Inspect lives in the shared editor, never in the capture overlay:** it works for a fresh capture,
  a paste and a Library reopen. _Rejected:_ Inspect on the live screen, which needs a frozen backdrop.
- **The ruler measures a pixel run, not an element:** it scans from the starting pixel within a
  tolerance (`DEFAULT_TOLERANCE` 10). _Rejected:_ element detection by text recognition or rectangles,
  which needs a native engine per platform and is blind to borderless containers. _Reopen when:_ owner
  QA finds the run wrong more often than right; add multi-line edge analysis first.
- **One colour conversion to sRGB, in Chromium's decode:** the buffer is read as `srgb` from a
  `willReadFrequently` canvas, because a `display-p3` buffer was off by 3 units on `#00ff00`. The
  embedded profile is the monitor's, so neither sRGB nor P3 is assumed, and a colour the monitor cannot
  show reads as what it showed. Out-of-gamut marks and "as captured" come from decoding a tile again.
  _Reopen when:_ the colour fixtures cannot pass in the shipped Electron.
- **Image pixels, not points; every distinct colour, not a palette:** no reliable scale exists for
  pasted or zoomed content, and the panel needs where each colour is used. _Rejected:_ logical units
  and palette libraries (Color Thief, node-vibrant). One buffer costs about 81 MiB at 6K; a GPU canvas
  kept 160 to 210 MiB more in the GPU process, which `willReadFrequently` avoids.

- **The close flush runs one request at a time and the editor saves until nothing is left unwritten:** a
  second close, or a quit, that arrives while one is in flight joins it, and a quit among them is the
  single continuation (it closes the window itself), so two saves never race and the quit teardown runs
  once. Cancelling a quit at the recording or export warning drops that pending continuation, so a flush
  that ends later does not quit again. The screenshot editor's flusher saves again until a pass finds
  nothing left to write, so an edit made during a save is never released unwritten; the main-process
  deadline is the only bound. The updater's Restart joins the same flush, saves first, and then quits
  with the flag set, so `quitAndInstall` is never held and re-issued by a plain `app.quit()`.
  _Rejected:_ a flush per caller (saves racing each other) and `beforeunload` alone (it cannot await).
  _Reopen when:_ a renderer other than the editors needs to hold a close.
- **A stored document older than its flat image reads as absent:** a flag-off save over a shot that
  already has a document leaves the document on disk, so reading it checks freshness against the PNG; a
  PNG written more than two seconds after the document means a classic editor changed the pixels, and
  the editor opens the flat PNG. The next canvas save replaces the stale document and its assets. A
  rename keeps the document's modified time when it copies it, and a move to another volume sets the
  document's time to the image's new time minus the gap it had, so a fresh document stays fresh however
  long the copy took and a stale one stays stale. _Rejected:_ deleting the document on a flag-off save
  (an editor that never read it must not wipe its layers). _Reopen when:_ the flag-off editor is removed.

## Gotchas

- **(Not built)** Per-save asset ids: a crash between assets and document can leave the old document over newer pixels.
- **Not confirmed on a packaged build:** that the updater's Restart installs through the close handshake on macOS and Windows.
- **(Not built)** Cloud sync of the document: the cloud carries only `<id>.png`, so a shot downloaded
  elsewhere is flat. See [re-editable screenshots](/backlog/screenshot-scene-doc/) and
  [text recognition](/backlog/image-editor-text-recognition/).
- **Colors counts hidden pixels** under an added image or an unlocked redaction; readout, loupe and ruler
  treat them as nothing. A pixel run stops at labels, icons and gradients.
- Non-goals: guides, grids, snapping, contrast checks and palette export.
