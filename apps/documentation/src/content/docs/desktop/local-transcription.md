---
title: Local transcription
description: On-device speech-to-text for macOS arm64 recordings using sherpa-onnx and NVIDIA Parakeet, stored in source time, auto-started on finish, and exported as SRT, VTT or TXT.
lastVerified: 2026-12-11
paths:
  - apps/kaipu-record/src/main/transcription
  - apps/kaipu-record/src/renderer/src/features/transcription
  - apps/kaipu-record/src/renderer/src/features/video-editor/transcript-panel.tsx
  - apps/kaipu-record/src/renderer/src/pages/settings/transcription-settings.tsx
  - apps/kaipu-record/src/shared/types/transcription.ts
  - apps/kaipu-record/THIRD_PARTY_NOTICES.md
---

## What it does

Kaipu transcribes local screen recordings on the user's machine on macOS arm64 with NVIDIA Parakeet TDT 0.6B (`int8`) through `sherpa-onnx-offline`. After a one-time, user-consented download of the speech engine and a speech model, transcription works fully offline and is free. Words appear in both the Library detail **Transcript** tab and the Video Editor **Transcript** side panel (with live spoken-word highlight, click-to-seek, search, copy, and SRT/VTT/TXT export), and finished recordings with audio start transcribing automatically whenever a model is installed.

## How it works

1. **Availability & model selection:** `locateEngine` enables transcription on `darwin/arm64` and reports `unsupported-platform` elsewhere. Unsupported hosts hide transcription entry points unless a recording already has a saved `.transcript.json`. `resolveActiveModel` picks the user's `transcriptionModelId` if installed, else `parakeet-tdt-0.6b-v3-int8` (25 European languages), else any installed model (such as `parakeet-tdt-0.6b-v2-int8`, English-only).
2. **Engine & model download:** Downloads are strictly user-initiated from Onboarding, Settings → Transcription, or a Transcribe action. `EngineStore` downloads the pinned `sherpa-onnx` v1.13.8 archive (`~18 MB`), verifies SHA-256, keeps only the CLI/version binaries and shared libraries, verifies `sherpa-onnx-version` and `--help`, and writes full Apache-2.0, MIT, and CC-BY-4.0 texts to `<userData>/speech-engine/<version>/THIRD_PARTY_NOTICES.txt`. `ModelStore` downloads each pinned Hugging Face file through `.partial` staging and SHA-256 verification.
3. **Decode & transcription pipeline:** The renderer decodes the recording's mixed audio track to 16 kHz mono PCM and streams chunks to main. Main owns the job from there: it short-circuits digital silence (`DIGITAL_SILENCE_DB = -70 dBFS` via `isAllSilent`) as `no-audio` before spawning Sherpa, otherwise slices 30 s windows with 3 s overlap (`midpoint-dedupe`), runs `sherpa-onnx-offline` in batches of four, checkpoints `.partial.json` after each batch for crash resume, and writes `.kaipu/<id>.transcript.json` (schema v1, integer source-time ms).
4. **Source-time projection:** Edits never rewrite `.transcript.json`. A single projection maps each word to `0..n` timeline occurrences across cuts, mutes (any mute overlap hides the whole word), and repeats; both the Library/Editor panels and SRT/VTT/TXT exports read it. Subtitle cues are rebuilt from the words that survive the edit, never cut from stored sentences. Zero-word transcripts distinguish "no speech detected" from edits where all spoken words were cut or muted.
5. **Auto-transcribe on finish:** `useAutoTranscribeOnRecord` (mounted once in `AppRoot`) listens to finished takes and starts an automatic job only when every gate passes: local recording, `hadAudioInput === true` (latched only while actively recording, not during countdown or pause), `durationMs >= 500`, `autoTranscribeRecordings !== false`, no running job in renderer or main, engine available, and an installed `ready` model.

## Modes & flags

The `transcription` release flag has been retired; transcription is enabled by default on supported platforms (`darwin/arm64`).

| Setting / Override         | Default | Scope                                   | Behavior                                                                                                                                             |
| -------------------------- | ------- | --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `autoTranscribeRecordings` | `true`  | User setting (Settings → Transcription) | Starts transcription automatically after a narrated recording finishes; switch is shown only when the engine is available.                           |
| `transcriptionModelId`     | `null`  | User setting (Settings → Transcription) | Pins the active installed model; falls back cleanly via `resolveActiveModel` if removed or unset.                                                    |
| `KAIPU_TRANSCRIPTION`      | unset   | Unpackaged dev/UI catalog builds only   | Pins model/engine states (`missing`, `downloading[:1-99]`, `ready`, `failed`, `unavailable`) and refuses jobs/downloads; ignored in packaged builds. |

## Contracts

- **Zero-network model consent:** Automatic transcription never opens a download dialog or initiates an engine/model download.
- **Workspace isolation:** Every transcription job and progress broadcast carries `workspaceId`. Switching workspaces resets renderer job state and suppresses cross-workspace `libraryChanged` broadcasts; automatic `no-audio` exits stay quiet without stamping a failure badge.
- **Companion lifecycle:** `.kaipu/<id>.transcript.json` moves, renames, reconciles, and deletes alongside its recording; a job finishing after a move re-validates the target item before writing, and a media hash mismatch marks the transcript stale for automatic re-transcription when opened.
- **Single settings-store consumer & preload purity:** Renderer code reads settings only through `settings-store`; `src/shared/types/transcription.ts` contains no value imports from workspace packages.

## Decisions

- **The engine is the batch CLI `sherpa-onnx-offline`, run as a child process:** a recording is a batch job, and the CLI is the only option that works in Electron and stays on the machine. _Rejected:_ `sherpa-onnx-node` (throws `External buffers are not allowed` in Electron, also inside a `utilityProcess`); the websocket server (listens on every interface with no localhost flag, exits on a malformed payload, and is built for live dictation); a Swift/Core ML (FluidAudio) helper (a new runtime, macOS only, unmeasured). _Reopen when:_ the CLI fails on speed or memory, or the Node addon starts working in Electron.
- **Engine and model download in-app, with consent, as one download:** the ~18 MB engine and ~640 MB model show their combined size and destination first, then run as one download with one progress bar and one Cancel, so the installer stays small and no user pays for a binary they never use. _Rejected:_ engine in the installer (a separate fetch step hid the feature in dev and every installer carried the binary); model in the installer (+640 MB); cloud transcription (audio leaves the machine and needs an account). _Reopen when:_ Windows or Intel macOS binaries are added to `engine-catalog.ts`.
- **Everything downloaded is pinned and verified:** the engine by version, size and SHA-256 (`engine-catalog.ts`), the model by revision plus a SHA-256 per file (`models/catalog.ts`), staged in a `.partial` directory and installed with one rename; engine notices ship in `THIRD_PARTY_NOTICES`. A bump of the engine pin is checked by hand (`tar -tv`, `otool -L`, then size, SHA-256 and library list updated together); no automated check runs against the real archive. _Reopen when:_ pins are bumped often enough to justify an automated archive check.
- **"Not installed" is not "unavailable":** a missing engine or one that fails its handshake reads as a missing model, so the download is offered and reinstalls it; a fresh engine that still fails reports `engine-failed-to-start`; `unavailable` only means `unsupported-platform` (darwin/arm64 only, `engine-locator.ts`). _Reopen when:_ a second platform needs its own unavailable reasons.
- **Explicit exception to local-first:** the one download is the only network use; after it transcription is offline and no audio leaves the machine. _Reopen when:_ a hosted transcription option is proposed.
- **Fixed 30 s windows, 3 s overlap, midpoint dedupe, 4 segments per CLI call:** fixed windows ran twice as fast as energy VAD (real-time factor 0.031 vs 0.066) and no segment came back empty despite speech (energy VAD lost 3 in 60 minutes); batch 8 is ~10% faster but peaks at 3.0 GB, batch 2 is slower at 1.6 GB; engine v2.0.1 gave no gain over v1.13.8, so the pin stays. Each overlap has one cut point; the batch deadline is 30 s plus 2x its audio duration, the supervisor caps stdout at 64 MiB, and `TERM_GRACE_MS` gives a cancelled child time before SIGKILL. The three dedupe rules were never compared with each other; midpoint was chosen only because it removes a doubled boundary word. _Rejected:_ energy VAD segmentation. _Reopen when:_ 60 minutes cannot be done in reasonable time or memory, a sherpa-onnx release breaks the JSON or drops durations, or Windows becomes a target.
- **The renderer decodes once to 16 kHz mono PCM, main owns the job:** there is no ffmpeg (see [mediabunny over FFmpeg](/desktop/recording-pipeline/#why-mediabunny-and-not-ffmpeg)) and WebCodecs exists only in the renderer, so the renderer writes the PCM into `.kaipu/tmp`; after the decode, closing the editor does not stop the job, and main runs one job at a time. _Reopen when:_ main gains a decoder.
- **Parakeet v3 is the default model, v2 (English-only) the other entry:** v3 beat Whisper on Spanish (4.54% vs 6.91% WER, about a third of the latency, the owner's measurement). CC-BY-4.0 attribution is required, so the download prompt shows name, NVIDIA, licence and link, and the Apache-2.0 and MIT texts travel in the engine notices. _Reopen when:_ a model beats v3 on the owner's Spanish measurement.
- **Mixed audio is transcribed as is:** mic and system audio are already one track, so played music is transcribed too; segments with speech energy and no words are recorded as unresolved, not hidden. _Reopen when:_ capture separates mic and system audio into optional tracks.
- **Source-time companion file projected through edits:** Re-transcribing on edit or storing timeline-time captions breaks cheap reversible editing and duplicates work across repeats. _Reopen when:_ per-clip speed changes or text-based editing land.
- **Auto-transcribe on by default, single-flight skip when busy:** Removes post-recording click friction for users with an installed model while avoiding queue UI, cancellation, and cross-workspace scheduling complexity. _Rejected:_ opt-in default or FIFO background queue. _Reopen when:_ users record rapid back-to-back takes and report missed auto-transcripts.
- **Digital-silence short-circuit at `-70 dBFS`:** Recordings always carry an AAC track so mid-take unmuting works; aborting all-silent PCM before Sherpa avoids burning CPU/RAM and false "Transcribed" badges. _Rejected:_ omitting the AAC track at capture. _Reopen when:_ capture separates mic and system audio into optional tracks.

## Gotchas

- **Packaged-build Gatekeeper check still open (prod validation pending):** The downloaded `sherpa-onnx-offline` binary and its dylibs run from `<userData>` outside the signed app bundle; confirming that macOS Gatekeeper and the hardened runtime accept them on a packaged build (`bun run build:mac`) remains open.
- **Existing engine installs without notices file:** `ENGINE_FILES` deliberately excludes `THIRD_PARTY_NOTICES.txt` (`engine-store.ts`) so older engine installs remain valid without forcing a re-download; new installs write the file atomically.
- **Settings and UI map parity:** Adding or changing transcription UI states requires updating `apps/kaipu-record/src/shared/ui-map.ts` and `apps/kaipu-record/ui-catalog/` (`ui-catalog/coverage.test.ts` enforces parity).
- **Audio-input latch during countdown/pause:** `recorder-engine.ts` latches `hadAudioInput` only while actively recording (start, unmute toggle, resume) — not on mic connect during countdown or pause — so muted takes do not trigger wasted automatic jobs.
- **One copy of mediabunny in the renderer bundle:** with two copies, `AudioSampleSink` rejects the track and decoding fails.
- **The renderer keeps about 800 MB after the PCM is freed:** the decode bench saw it and nobody has found what holds it (figures in the spike README).
- **Memory peak:** the CLI peaks at about 2.1-3.0 GB at 4-8 segments per call.
- **Not built:** a named `SpeechRecognizer` port (the service plus the engine store play that role); Windows and Intel backends; serving engine or model from Kaipu's server; live captions, speaker labels, translation.
