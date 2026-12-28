---
title: "Image text recognition"
description: "How the image editor reads the words inside a screenshot through one port with a backend per OS (Apple Vision on macOS, Windows.Media.Ocr on Windows), and how the macOS warm-up pays the slow first run."
lastVerified: 2026-12-11
paths:
  - apps/kaipu-record/src/main/screenshots/text-recognition
  - apps/kaipu-record/src/main/screenshots/text-recognition-service.ts
  - apps/kaipu-record/src/main/screenshots/screenshot-text.ts
  - apps/kaipu-record/native/text-recognition
  - apps/kaipu-record/scripts/build-mac-local.sh
  - apps/kaipu-record/scripts/measure-windows-ocr.ts
  - .github/workflows/text-recognition-windows.yml
  - packages/domain/src/schemas/text-recognition.ts
  - apps/kaipu-record/src/renderer/src/features/screenshots/text-selection
---

## What it does

The image editor can select and copy the text inside a screenshot, and offer recognized blocks as
targets to hide. Recognition runs in main with the engine the OS already ships, off the editing
path: the text tools show as pending until the answer arrives and the canvas is never blocked.
Where no backend answers, the editor works without the text tools. Usage, file layout and the
one-click hide are in [image editor text recognition](/backlog/image-editor-text-recognition/).

## How it works

1. The renderer asks main to recognize a PNG through the port, `TextRecognizer.recognize(png)` in
   `@kaipu/domain`, so main and the renderer validate the same `RecognizedWord`: text, a box in
   source pixels (top-left origin), a line index, a confidence and an optional `continues`.
2. Calls are queued and run one at a time, in arrival order. A failed call does not block the queue.
3. On macOS a Swift helper (`native/text-recognition`) reads the PNG from stdin, runs Apple Vision
   at the `accurate` level with language correction and prints versioned JSON. Main allows 45 s.
4. On Windows, `windows-ocr.ts` runs a PowerShell 5.1 script over `Windows.Media.Ocr`, passed with
   `-EncodedCommand`, PNG as base64 on stdin. It uses the profile's OCR languages, scales images
   above the engine's maximum and rotates boxes back by the text angle. Main allows 30 s.
5. Main validates the output. A missing helper, a non-zero exit, a timeout or an invalid result
   returns `"unavailable"`; the port never throws. A word is capped at 512 UTF-16 units and a
   result at 20 000 words; only size errors are repaired, any other malformed entry fails the image.
6. Tokens over 512 units are split into proportional chunks, never inside a surrogate pair, in the
   helper and again in `split-long-words.ts`. Each chunk after the first is marked `continues`, and a
   filter that drops a chunk clears it on the next, so a copy never glues a continuation onto another
   word. Reading order sorts a token's chunks by their head, so no other word lands between them.
7. The result goes to `.kaipu/<id>.text.json` (`schemaVersion` 1): one entry per asset id with the
   sha256 of the PNG it was read from, so a different image is recognized again.
8. On every save the renderer sends the words outside every baked redaction and main rewrites the
   file from them; a save without them deletes it. A recognition that finishes after a save,
   rename or delete of its item is discarded.
9. On macOS, with the helper present, main runs one recognition of a small bundled image
   (`warm-up-image.ts`) in the background. It starts at whichever comes later: a fixed 8 s timer
   after launch (no idle check), or the renderer's first report that `image-text` is on. It runs
   once per launch and its failure is never shown.
10. The editor's recognizer is wrapped by `withWarmUpGate`. A request that arrives while the
    warm-up runs waits for it instead of starting a second cold helper; the wait is not capped, so
    a helper that answers `--version` but hangs on recognition costs up to 45 s of warm-up, then
    the request's own 45 s. If it hangs on `--version`, the warm-up gives up after 2 s. A request
    that arrives before the warm-up starts cancels it.

## Modes & flags

| Setting                              | Effect                                                                                                                                                                                                 |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `image-text` flag                    | Defaults on only for macOS. The Windows backend is in code but the flag is off.                                                                                                                        |
| `KAIPU_TEXT_RECOGNITION=unavailable` | Unpackaged builds only: the port answers "unavailable"; no warm-up runs.                                                                                                                               |
| `KAIPU_TEXT_RECOGNITION=delay:<ms>`  | Unpackaged builds only: delays the answer. The UI catalog uses 60 s to hold the "reading" state. The warm-up never runs with either value: a delayed warm-up would make every request queue behind it. |

## Decisions

- **One port, and the engine each OS already ships:** Vision through an in-house Swift helper built
  with `swiftc`, and `Windows.Media.Ocr` from PowerShell with no compiled module. _Rejected:_ one
  WASM engine everywhere (tesseract.js, PaddleOCR), which needs a language-data download or a large
  bundle and reads small interface text worse; an npm Vision wrapper, which compiles at install or
  ships a binary we did not build, and the repo forbids install scripts. _Reopen when:_ Windows
  takes over 1.5 s cold (met on a CI VM, see Gotchas; the owner has not decided), Vision takes over
  1.5 s on the oldest supported Mac, or Linux capture is added.
- **Failure means "unavailable" and the editor keeps working:** recognition is an extra, so a broken
  backend must not stop editing.
- **Long tokens are split in the helper and again in main:** one rejected word fails the whole
  image, and main cannot trust a helper it did not build (the Windows script has no split).
- **45 s timeout on macOS:** the first run compiles Vision's model in the Neural Engine (13.5 s on
  the Mac mini), and a 10 s timeout would turn first use into "unavailable". Recognition is off the
  editing path, so the wait is acceptable.
- **Calls are serialized:** each spawns a helper that loads a model, so a burst of screenshots must
  not start a burst of processes. A quit kills the helpers and the warm-up timer, and a service
  built after it answers "unavailable".
- **The cache is keyed by the sha256 of the PNG bytes and holds only words outside baked
  redactions:** a changed image never gets stale words. _Rejected:_ memory only, which reopens
  slower and leaves no path to searching by text.
- **A locked redaction is not projected onto words:** it is already in the pixels OCR read, so no
  word exists under it, and projecting it against a moved base would hide innocent words.
- **Vision runs at `accurate`, not `fast`:** `fast` is 2-3 times quicker but recognized 44.5% of
  the words in 11-13 px text.
- **No warm-up stamp:** macOS can drop Vision's compiled model (an OS update, possibly a reboot)
  while the helper is unchanged, so a stamp would skip the warm-up exactly when needed. A warm run
  costs 0.5-0.9 s in the background.

## Gotchas

- **Not built:** a Linux backend (no WASM fallback), a measurement on a real Windows 10 or 11
  install, a cache that survives a classic-editor save, and Library search by recognized text (a
  non-goal).
- **The Windows cold call is over the reopen threshold.** `text-recognition-windows.yml` runs
  `measure-windows-ocr.ts` on a GitHub VM: the first call took 3.4 s, later ones 0.5-0.8 s. The
  cause (first load of the OCR engine and its language data) is a hypothesis, and whether it
  recurs after every boot is not measured. Keeping PowerShell, a compiled helper or a WASM
  fallback is pending with the owner.
- **The macOS cold first run is not confirmed as a cause of slow reads.** The M0 spike measured
  13.5 s and owner QA about 20 s, against 0.5-0.9 s warm. But on a Mac mini a fresh helper read a
  2000x1441 screenshot in 0.34 s, so it did not reproduce. If a delay survives the warm-up, look at
  the renderer reading the image bytes and at `recognizeScreenshotText` waiting on the item lock
  behind a save.
- **Windows reports confidence 1 for every word** (the engine has none). Only a missing PowerShell
  is remembered for the session; any other failure, such as no OCR language pack, is retried on the
  next request. It must be Windows PowerShell 5.1 by absolute path under `%SystemRoot%`, never
  `pwsh`, which cannot load the WinRT types.
- **A dmg without the helper ships "Select text" as silently unavailable.** `build-mac-local.sh`
  checks it after `npm run build` and stops before notarization; `build:native-capture` builds it
  through `build:text-recognition`.
- **A helper the OS kills reports its signal** (AMFI sends SIGKILL to a badly signed binary), not
  "exit code null". Windows has no signals, so the tests of this skip there.
- **The two engines return different words for the same image**, so tests use per-platform fixtures.
