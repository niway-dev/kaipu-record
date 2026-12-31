# Third-party notices

The third-party software and models Kaipu Record downloads for local transcription (NIW2-818), and
the encoder it bundles with its own licence obligations. Other npm dependencies carry their licence in
their own package. Each entry says how its facts were checked: **verified** means read from
the pinned artifact or its upstream page on the date given; **not verified** means stated from
upstream's published terms and not re-read against the pinned artifact.

## AAC encoder (bundled in the app)

### `@mediabunny/aac-encoder` 1.66.0

- Used only where the system cannot encode AAC (Linux, Windows without the media feature pack).
- License: MPL-2.0, <https://mozilla.org/MPL/2.0/>. Unmodified. Source:
  <https://github.com/Vanilagy/mediabunny> (verified in the installed package, 2026-12-29).

### FFmpeg `libavcodec` and `libavutil`, compiled to WASM inside that package

- License: LGPL-2.1-or-later. Upstream's build enables no GPL, version 3 or nonfree component, and
  FFmpeg is unmodified (stated in the package's README, read 2026-12-29).
- Source: commit
  [`60a2818f76d`](https://github.com/FFmpeg/FFmpeg/commit/60a2818f76dcd1fee3155b1791304af104a0fc1b).
  To use a modified FFmpeg, rebuild the package with the steps in its README and rebuild Kaipu, whose
  source is public.
- The full license texts ship with the app, in
  `node_modules/@mediabunny/aac-encoder/licenses/ffmpeg/` inside `app.asar`.

## Speech recognition model (downloaded, not bundled)

### NVIDIA Parakeet TDT 0.6B v3 and v2 (int8 ONNX conversions)

- Credit shown in the download prompt (`attribution` in `src/main/transcription/models/catalog.ts`):
  "Speech recognition: NVIDIA Parakeet TDT 0.6B v3 (CC-BY-4.0). Weights by NVIDIA, int8 ONNX
  conversion by the sherpa-onnx community." (v2 for the other entry).
- License: Creative Commons Attribution 4.0 International (CC-BY-4.0),
  <https://creativecommons.org/licenses/by/4.0/>. The model is by NVIDIA; Kaipu changes nothing in
  the weights.
- Upstream: <https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3> (verified in invisible-assistant's
  provenance ledger, 2026-10-27; not re-read here).
- What the app downloads: the int8 ONNX conversion made by the sherpa-onnx community,
  `csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8` at revision
  `2bda32ec70b097a55adaa07d9a7173915b43cc78` (v2: `...-v2-int8` at
  `1ab9323565ddb038682214b292f588070a538ce2`). The revisions and per-file SHA-256 are pinned in
  `src/main/transcription/models/catalog.ts`; sizes and hashes of the large files were confirmed
  against the Hugging Face headers on 2026-11-15 (verified).
- The files are fetched at the person's request, stored in the app's data folder and never part of
  the installer.

## Speech engine (downloaded by the app into its data folder: macOS arm64, Windows x64, Linux x64)

### sherpa-onnx `sherpa-onnx-offline`, release `v1.13.8`

- License: Apache-2.0, <https://www.apache.org/licenses/LICENSE-2.0>. Upstream:
  <https://github.com/k2-fsa/sherpa-onnx> (the full text in `THIRD_PARTY_NOTICES.txt` matches the
  `LICENSE` at tag `v1.13.8`, checked 2026-12-09; the release archive ships no license file of its own).
- Pinned in `src/main/transcription/engine/engine-catalog.ts` with the SHA-256 of each archive (verified):
  the GitHub release archive on macOS and Linux, the project's PyPI wheels `sherpa_onnx_bin` and
  `sherpa_onnx_core` on Windows.
- Kaipu runs it as a separate process; it does not link it.

### ONNX Runtime (`libonnxruntime.dylib`, `libonnxruntime.so`, `onnxruntime.dll`)

- License: MIT. Upstream: <https://github.com/microsoft/onnxruntime> (the MIT text matches upstream's
  `LICENSE`, checked 2026-12-09; the sherpa-onnx archive ships no license file for it).
- Comes inside the sherpa-onnx archives; the app keeps it next to the CLI in its data folder.

## Where the notices are

The engine is downloaded from the upstream sherpa-onnx release into the app's data folder, not
shipped in the installer. On install, `EngineStore` writes `THIRD_PARTY_NOTICES.txt` (the full
Apache-2.0 and MIT license texts plus the NVIDIA Parakeet CC-BY-4.0 attribution) into
`<userData>/speech-engine/<version>/THIRD_PARTY_NOTICES.txt`, alongside the binaries and
libraries. The text lives in `src/main/transcription/engine/engine-notices.ts`. Installs made
before this file existed stay valid and simply lack it until the engine is reinstalled.
