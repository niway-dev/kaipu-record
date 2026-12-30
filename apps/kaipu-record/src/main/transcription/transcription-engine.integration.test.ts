import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TranscriptionJobProgress } from "@shared/types/transcription";
import { downloadVerifiedFile } from "./download-file";
import { inspectEngineDir } from "./engine/engine-locator";
import { EngineStore } from "./engine/engine-store";
import { runBatch } from "./engine/sherpa-supervisor";
import { DEFAULT_MODEL_ID, getModel } from "./models/catalog";
import { ModelStore } from "./models/model-store";
import { parseTranscript } from "./transcript-file";
import { TranscriptionService } from "./transcription-service";

/**
 * Runs the real engine. Skipped unless one of these is set:
 * - KAIPU_SPEECH_ENGINE_DIR (the engine root with bin/ and lib/) and KAIPU_SPEECH_MODEL_DIR (a
 *   Parakeet model folder): an engine and a model unpacked by hand.
 * - KAIPU_SPEECH_INSTALL=1: downloads both (~690 MB) with the app's own stores, as a person's
 *   machine does, into a folder whose name is not ASCII.
 */
const install = process.env.KAIPU_SPEECH_INSTALL === "1";
let engineDir = process.env.KAIPU_SPEECH_ENGINE_DIR;
let modelDir = process.env.KAIPU_SPEECH_MODEL_DIR;

/** Two of the clips that ship with the model, at its pinned revision. */
const CLIPS = [
  {
    name: "en.wav",
    phrase: /what your country can do for you/gi,
    sizeBytes: 184_608,
    sha256: "148b936b43ce7c546a866e64da059f0458aee2d65e617f16e9d94f06e8d99ed6",
  },
  {
    name: "es.wav",
    // Not "… por ti": the last word varies with the CPU, and the test counts repetitions.
    phrase: /puede hacer tu país/gi,
    sizeBytes: 235_052,
    sha256: "49fd2cfa4b62db7068143c582b35de9d31ec2733495ece3611105131d21de06c",
  },
];

/** A mono 16-bit WAV with a 44-byte header, resampled to 16 kHz. */
function toEnginePcm(wav: Buffer): Buffer {
  const rate = wav.readUInt32LE(24);
  const samples = Math.floor((wav.length - 44) / 2);
  const out = Buffer.alloc(Math.floor((samples * 16_000) / rate) * 2);
  for (let i = 0; i < out.length / 2; i++) {
    const at = Math.min(Math.round((i * rate) / 16_000), samples - 1);
    out.writeInt16LE(wav.readInt16LE(44 + at * 2), i * 2);
  }
  return out;
}

describe.skipIf(!install && (!engineDir || !modelDir))("transcription with the real engine", () => {
  let root: string;
  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "kaipu-transcripción-日本語-"));
    if (!install) return;
    engineDir = await new EngineStore({ rootDir: join(root, "speech-engine") }).install();
    modelDir = await new ModelStore({ rootDir: join(root, "models") }).download(
      DEFAULT_MODEL_ID,
      () => {},
    );
  }, 900_000);
  afterAll(async () => {
    await rm(root, { recursive: true, force: true });
  });

  async function runJob(
    pcm: Buffer,
    durationMs: number,
  ): Promise<{ transcriptPath: string; events: TranscriptionJobProgress[] }> {
    const transcriptPath = join(root, ".kaipu", "rec.transcript.json");
    await mkdir(join(root, ".kaipu"), { recursive: true });
    await writeFile(join(root, "rec.mp4"), "media");
    const events: TranscriptionJobProgress[] = [];
    const service = new TranscriptionService({
      locateEngine: () => inspectEngineDir(engineDir!),
      engineStore: { install: async () => engineDir! },
      modelStore: {
        status: () => ({ state: "ready", dir: modelDir! }),
        locate: () => modelDir!,
        destination: () => modelDir!,
        download: async () => modelDir!,
        cancel: () => {},
        remove: async () => {},
      },
      openVault: () => ({
        tmpDir: join(root, ".kaipu", "tmp"),
        resolve: async (target) =>
          target.id === "rec"
            ? {
                id: "rec",
                assetId: "a",
                mediaPath: join(root, "rec.mp4"),
                transcriptPath,
              }
            : null,
        withItemLock: (_id, fn) => fn(),
      }),
      runBatch,
      hashMedia: async () => "hash",
      now: () => new Date(),
      broadcastJob: (progress) => events.push(progress),
      broadcastModel: () => {},
    });

    const begin = await service.begin({
      id: "rec",
      assetId: "a",
      modelId: DEFAULT_MODEL_ID,
      durationMs,
    });
    if (begin.status !== "accepted") throw new Error(`refused: ${begin.reason}`);
    for (let at = 0; at < pcm.length; at += 1_000_000) {
      const slice = pcm.subarray(at, at + 1_000_000);
      await service.chunk(
        begin.jobId,
        slice.buffer.slice(slice.byteOffset, slice.byteOffset + slice.length) as ArrayBuffer,
      );
    }
    await service.end(begin.jobId);
    const terminal = ["done", "failed", "cancelled"];
    await expect
      .poll(() => terminal.includes(events.at(-1)?.phase ?? ""), {
        timeout: 120_000,
        interval: 250,
      })
      .toBe(true);
    const last = events.at(-1);
    if (last?.phase !== "done") {
      throw new Error(`the job ended as ${last?.phase} (${last?.failure ?? "no failure code"})`);
    }

    return { transcriptPath, events };
  }

  it("transcribes a quiet room into a valid transcript", async () => {
    // Not digital silence: that ends as `no-audio` before the engine runs.
    const hiss = Buffer.alloc(5 * 32_000);
    for (let i = 0; i < hiss.length; i += 2) hiss.writeInt16LE((i % 7) * 40 - 120, i);
    const { transcriptPath } = await runJob(hiss, 5000);
    const parsed = parseTranscript(JSON.parse(await readFile(transcriptPath, "utf8")));
    expect(parsed.ok).toBe(true);
  }, 150_000);

  // Each clip seven times over: longer than one 30 s window, so segments overlap. One language per
  // job: the model drops words where the language changes inside a window.
  it.skipIf(!install).each(CLIPS)(
    "transcribes $name after a real install",
    async ({ name, sizeBytes, sha256, phrase }) => {
      const path = join(root, name);
      const { revision, files } = getModel(DEFAULT_MODEL_ID)!;
      await downloadVerifiedFile({
        name,
        sizeBytes,
        sha256,
        url: `${files[0]!.url.split(revision)[0]}${revision}/test_wavs/${name}`,
        path,
        signal: new AbortController().signal,
        fetchImpl: fetch,
        allowInsecureHttp: false,
        onBytes: () => {},
      });
      const clip = Buffer.concat([toEnginePcm(await readFile(path)), Buffer.alloc(32_000)]);
      const pcm = Buffer.concat(Array.from({ length: 7 }, () => clip));
      const durationMs = Math.round((pcm.length / 32_000) * 1000);
      expect(durationMs).toBeGreaterThan(30_000);

      const { transcriptPath } = await runJob(pcm, durationMs);
      const parsed = parseTranscript(JSON.parse(await readFile(transcriptPath, "utf8")));
      if (!parsed.ok) throw new Error(parsed.message);
      const text = parsed.transcript.words.map((word) => word.text).join(" ");
      console.log(`${process.platform}-${process.arch}: ${text}`);
      expect(parsed.transcript.segments.length).toBeGreaterThan(1);
      expect(text.match(phrase)).toHaveLength(7);
    },
    300_000,
  );

  // A 16 kHz mono 16-bit WAV with speech longer than one 30 s window, so the job cuts overlapping
  // segments and reconciles them. Optional: KAIPU_SPEECH_SAMPLE_WAV.
  it.skipIf(!process.env.KAIPU_SPEECH_SAMPLE_WAV)(
    "transcribes spoken audio into ordered words in source time",
    async () => {
      const wav = await readFile(process.env.KAIPU_SPEECH_SAMPLE_WAV!);
      const pcm = wav.subarray(44);
      const durationMs = Math.round((pcm.length / 32_000) * 1000);
      const { transcriptPath } = await runJob(pcm, durationMs);
      const parsed = parseTranscript(JSON.parse(await readFile(transcriptPath, "utf8")));
      if (!parsed.ok) throw new Error(parsed.message);
      const { words, segments } = parsed.transcript;
      expect(segments.length).toBeGreaterThan(1);
      expect(words.length).toBeGreaterThan(20);
      for (let i = 1; i < words.length; i++) {
        expect(words[i]!.startMs).toBeGreaterThanOrEqual(words[i - 1]!.startMs);
      }
      expect(words.at(-1)!.endMs).toBeLessThanOrEqual(durationMs + 100);
    },
    300_000,
  );
});
