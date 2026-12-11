# Transcription M0 spike (NIW2-818)

Measures Parakeet TDT 0.6B v3 int8 through the `sherpa-onnx-offline` batch CLI on whole recordings,
to choose the segmentation, the batch size and the sherpa-onnx release. The results, with the
machine named, are at the end of this file; the shipped design is in
[desktop/local-transcription](../../../../documentation/src/content/docs/desktop/local-transcription.md).
Nothing here ships; the production modules are in `src/main/transcription/`.

The script never prints or saves transcript text. `--save-words` writes the words to a path you
choose; keep it outside the repository.

## What you need

- A sherpa-onnx release unpacked so that `<runtime>/bin/sherpa-onnx-offline` exists (v1.13.8 and
  v2.0.1 were measured). Use a fresh empty directory for a downloaded archive.
- The Parakeet v3 int8 model directory (`encoder.int8.onnx`, `decoder.int8.onnx`,
  `joiner.int8.onnx`, `tokens.txt`).
- macOS. `run.ts` wraps the CLI in BSD `/usr/bin/time -l`, parses its `maximum resident set size`
  line and sets `DYLD_LIBRARY_PATH`, so it fails on Linux at the first batch.
- `bun`, `ffmpeg`, and `say` (macOS) for the synthetic fixtures.

## Make the inputs

16 kHz mono 16-bit WAV, cut with ffmpeg from a recording:

```bash
ffmpeg -i recording.mp4 -t 300 -ac 1 -ar 16000 -c:a pcm_s16le r05.wav
```

Synthetic fixtures with known words (the answer key a real recording does not have):

```bash
bun make-fixtures.ts /tmp/m0-fixtures <prose files...>
```

It writes a continuous English passage and a Spanish passage with their true words, and two
word-by-word files with the true start and end of every word (marks by construction, not by ear, so
they carry a trimming bias, so scores against them are an upper bound; the spec's "hand-marked words" is replaced by this).

## Run

```bash
bun run.ts --audio r20.wav --runtime <sherpa dir> --model <model dir> \
  --strategy fixed --batch 4 --rule midpoint-dedupe
```

These are also the defaults. An unknown `--strategy` or `--rule` value stops the run with an error
that lists the allowed values.

| Flag                                        | Meaning                                                                 |
| ------------------------------------------- | ----------------------------------------------------------------------- |
| `--strategy single`                         | the whole file in one CLI call (reference)                              |
| `--strategy fixed`                          | windows of `--window-ms` (30 000) overlapping by `--overlap-ms` (3 000) |
| `--strategy energy`                         | energy VAD regions, padded, long ones split with overlap                |
| `--batch N`                                 | segments per CLI call                                                   |
| `--threads N`                               | CLI threads (4)                                                         |
| `--max-segment-ms N`                        | longest energy-VAD region before it is split with overlap               |
| `--rule spec / midpoint / midpoint-dedupe`  | how overlapping segments are joined (see `words.ts`)                    |
| `--truth words.json` / `--marks marks.json` | score against the true words / the true word times                      |
| `--reference words.json`                    | score against another run's saved words                                 |

It prints one JSON object: wall time of the CLI calls, peak RSS of the CLI (one process, read from
`/usr/bin/time -l`), segment and seam counts, words, `emptyWithSpeech` (segments with at least one
second of voiced frames and no words), `adjacentDuplicates`, and the comparison with the truth,
marks or reference when given.

## Results (2026-11-15)

Apple M5 Mac (24 GB), `sherpa-onnx-offline` with Parakeet TDT 0.6B v3 int8, 4 threads. The 5- and
20-minute inputs are cut from one real recording; the 60-minute input joins a 54-minute recording
and a 6-minute one. Every figure is one run, taken while other work used the machine, so read
differences under about 10% as noise. No transcript text is committed.

| Choice              | Decision                                                | Numbers behind it                                                                                       |
| ------------------- | ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Segmentation        | Fixed 30 s windows, 3 s overlap, rule `midpoint-dedupe` | RTF 0.031 vs 0.066 for energy VAD (60 min, batch 8); no empty-with-speech segment (energy VAD: 3)       |
| Batch size          | 4 segments per CLI call                                 | RTF 0.033, 2.1 GB peak; 8 is about 10% faster but peaks at 3.0 GB; 2 is slower (45 s vs 40 s on 20 min) |
| sherpa-onnx release | Stay on v1.13.8                                         | v2.0.1 gives the same speed (RTF 0.064 vs 0.066), memory, word count (8454 vs 8489) and timing          |
| Silero VAD          | Not measured                                            | No fixed-window segment came back empty despite voiced audio, so there was no problem for it to fix     |

| Audio                  | Segments | CLI wall time | RTF   | Peak RSS |
| ---------------------- | -------- | ------------- | ----- | -------- |
| 5 min (batch 8)        | 11       | 9 s           | 0.030 | 3.0 GB   |
| 20 min                 | 45       | 40 s          | 0.033 | 2.1 GB   |
| 60 min (concatenation) | 134      | 126 s         | 0.035 | 2.2 GB   |

Peak RSS grows with batch size (energy VAD, 20 min: 1.3 GB at 1 per call, 2.0 at 4, 2.9 at 8, 4.7
at 16, 7.3 at 32), which is why the batch stays small. Boundary words on known synthetic text
(English, 900 words): a single pass scored 10.7% word error, fixed windows 9.9%, energy VAD 11.6%;
fixed windows lose three more words than one pass across 11 seams and insert three fewer. One
synthetic passage in one run cannot separate the three. The three join rules (`spec`, `midpoint`,
`midpoint-dedupe`) were not compared with each other; `midpoint-dedupe` is the only one that removes
a doubled boundary word.
