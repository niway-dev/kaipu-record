/**
 * GIF export worker (NIW2-217) — Web Worker (OffscreenCanvas + WebCodecs, no DOM).
 *
 * Frames are sampled at fixed timeline times `i / fps` over the (already sliced) plan,
 * decoded with `CanvasSink.canvasesAtTimestamps`, composed at SOURCE resolution through
 * the same `createOutputComposer` the MP4 export uses (privacy redactions, zoom crop and
 * overlays are identical by construction), downsampled once to the GIF size and streamed
 * into `GifStreamWriter` (gif-encode.ts). Nothing is written to disk here: the finished
 * file is transferred to the renderer, which saves it through the `gifSave` IPC.
 *
 * "still" mode (NIW2-764) runs the same renderer for ONE timeline time and returns the
 * composed SOURCE-size frame as a PNG: no palette, no GIF downscale, nothing encoded here
 * but the PNG, so a captured frame is what an export shows at that time (redactions
 * included).
 *
 * "estimate" mode runs the same pipeline on a few sampled frame pairs and reports an
 * approximate file size (FR 6).
 *
 * Webcam (features/webcam): the same layer as the MP4, through the same composer; the webcam frame
 * for each sampled time comes from a second Input opened only when the plan has a webcam.
 */
import { ALL_FORMATS, BlobSource, CanvasSink, Input } from "mediabunny";
import type { InputVideoTrack } from "mediabunny";
import { exportCanvasSinkOptions } from "./canvas-sink-options";
import type { WebcamTrackMessage } from "./export-messages";
import { createOutputComposer } from "./compose-output-frame";
import { gifFrameSchedule, locateTimelineTime } from "./export-plan";
import { recordingsUsed } from "./export-recordings";
import {
  buildGlobalPalette,
  estimateGifBytes,
  GifStreamWriter,
  measureFramePair,
} from "./gif-encode";
import { GIF_HARD_CAP_BYTES, type GifStartMessage, type GifWorkerMessage } from "./gif-messages";
import { clipSource } from "./joined-media";
import { openWebcamSourceOrNone, type WebcamSource } from "./webcam-source";

type WorkerSelf = typeof self & {
  onmessage: ((event: MessageEvent<GifStartMessage>) => void) | null;
  postMessage(message: GifWorkerMessage, transfer?: Transferable[]): void;
};

const workerSelf = self as unknown as WorkerSelf;
const post = (message: GifWorkerMessage, transfer: Transferable[] = []): void =>
  workerSelf.postMessage(message, transfer);

/** Frames quantized for the shared palette (spec: 6–8 evenly spaced). */
const PALETTE_SAMPLES = 8;
/** Frame pairs encoded for the size estimate (spec: about 5). */
const ESTIMATE_PAIRS = 5;

class TooLargeError extends Error {}

workerSelf.onmessage = (event: MessageEvent<GifStartMessage>) => {
  void run(event.data).catch((error: unknown) => {
    post({
      type: "error",
      message: error instanceof Error ? error.message : String(error),
      code: error instanceof TooLargeError ? "too-large" : undefined,
    });
  });
};

async function run(msg: GifStartMessage): Promise<void> {
  // One Input, sink and webcam per recording the plan's clips read, keyed by
  // `SceneSource.id` (null = the opened recording), like the MP4 worker
  // (features/video-editor-timeline).
  const joined = msg.joined ?? [];
  const inputs: Input[] = [];
  const webcams = new Map<string | null, WebcamSource>();
  const tracks = new Map<string | null, InputVideoTrack>();
  try {
    // A broken webcam file never fails the GIF: it goes on without the layer.
    const onWebcamError = (error: unknown): void =>
      post({
        type: "webcam-error",
        message: error instanceof Error ? error.message : String(error),
      });
    // The opened recording is absent (null blob) when no frame reads it: a still over a joined
    // recording. Only the files given are opened.
    const files: Array<{ key: string | null; blob: Blob; webcam: WebcamTrackMessage | null }> = [
      ...(msg.sourceBlob ? [{ key: null, blob: msg.sourceBlob, webcam: msg.webcam }] : []),
      ...joined.map((j) => ({ key: j.sourceId as string | null, blob: j.blob, webcam: j.webcam })),
    ];
    // A plan of only slides needs no track; a clip needs its own recording's.
    const used = new Set(recordingsUsed(msg.plan).map((id) => id ?? null));
    for (const file of files) {
      const input = new Input({ source: new BlobSource(file.blob), formats: ALL_FORMATS });
      inputs.push(input);
      const webcam = await openWebcamSourceOrNone(file.webcam, msg.plan.webcam, onWebcamError);
      if (webcam) webcams.set(file.key, webcam);
      const track = await input.getPrimaryVideoTrack();
      if (track) tracks.set(file.key, track);
      else if (used.has(file.key)) throw new Error("source has no video track");
    }
    const renderer = createFrameRenderer(msg, tracks, webcams);
    if (msg.mode === "estimate") await runEstimate(msg, renderer);
    else if (msg.mode === "still") await runStill(msg, renderer);
    else await runExport(msg, renderer);
  } finally {
    for (const webcam of webcams.values()) webcam.dispose();
    for (const input of inputs) input.dispose();
  }
}

interface FrameRenderer {
  /**
   * Composed RGBA at the GIF size for each timeline time, in the given order. With `still`
   * nothing is downsampled or read back (`rgba` is empty, the frame stays on `full`), and a
   * time with no decodable frame throws instead of repeating the previous composition.
   */
  render(
    times: number[],
    options?: { still?: boolean },
  ): AsyncGenerator<{ i: number; rgba: Uint8ClampedArray }>;
  /** The GIF-size canvas holding the last rendered frame (for the poster). */
  canvas: OffscreenCanvas | null;
  /** The source-size canvas the frames are composed on. */
  full: OffscreenCanvas;
}

function createFrameRenderer(
  msg: GifStartMessage,
  tracks: ReadonlyMap<string | null, InputVideoTrack>,
  webcams: ReadonlyMap<string | null, WebcamSource>,
): FrameRenderer {
  const { source, output, plan } = msg;
  const joinedRefs = (msg.joined ?? []).map((j) => ({ sourceId: j.sourceId, offset: j.offset }));
  const full = new OffscreenCanvas(source.width, source.height);
  const fullCtx = full.getContext("2d");
  // A still is the full frame as it is: no GIF-size canvas.
  const small = msg.mode === "still" ? null : new OffscreenCanvas(output.width, output.height);
  const smallCtx = small?.getContext("2d", { willReadFrequently: true }) ?? null;
  if (!fullCtx || (small && !smallCtx)) throw new Error("gif-worker: no 2D context");
  // Start black, so a range whose first decode fails never shows stale pixels.
  fullCtx.fillStyle = "#000";
  fullCtx.fillRect(0, 0, source.width, source.height);
  if (smallCtx) {
    smallCtx.imageSmoothingEnabled = true;
    smallCtx.imageSmoothingQuality = "high";
  }

  const compose = createOutputComposer({
    ctx: fullCtx,
    width: source.width,
    height: source.height,
    camera: msg.camera,
    cursor: msg.cursor,
    redactions: plan.redactions,
    overlayWindows: plan.overlayWindows,
    overlayBitmaps: new Map(msg.overlays.map((o) => [o.overlayId, o.bitmap])),
    webcam: plan.webcam,
    sourceEndSeconds: plan.sourceDurationSeconds,
    // Floating images (spec 2026-11-13): the sliced plan's clock is offset to the timeline's.
    floating: {
      plan: plan.floating,
      bitmaps: new Map<string, ImageBitmap>(
        (msg.mediaImages ?? []).map((m) => [m.assetId, m.bitmap]),
      ),
    },
    // features/video-editor-background: composed on `full` (source size) like the rest, then
    // downscaled by `grab()`.
    background: plan.background,
    motionBlur: null,
  });
  const slides = new Map(msg.slides.map((s) => [s.assetId, s.bitmap]));
  // One sink per recording, each letterboxed to the one output size
  // (features/video-editor-background).
  const sinks = new Map<string | null, CanvasSink>(
    [...tracks].map(([key, track]) => [
      key,
      new CanvasSink(track, exportCanvasSinkOptions(source.width, source.height)),
    ]),
  );

  const grab = (still: boolean): Uint8ClampedArray => {
    if (still || !smallCtx) return new Uint8ClampedArray(0);
    smallCtx.drawImage(full, 0, 0, output.width, output.height);
    return smallCtx.getImageData(0, 0, output.width, output.height).data;
  };

  async function* render(
    times: number[],
    options: { still?: boolean } = {},
  ): AsyncGenerator<{ i: number; rgba: Uint8ClampedArray }> {
    const still = options.still === true;
    // Group consecutive times that land in the same clip segment into one decode batch.
    let i = 0;
    while (i < times.length) {
      const located = locateTimelineTime(plan, times[i]);
      if (!located) throw new Error(`gif-worker: no segment at ${times[i]}`);
      const { segment } = located;
      if (segment.kind === "slide") {
        compose.slide(slides.get(segment.assetId), times[i]);
        yield { i, rgba: grab(still) };
        i++;
        continue;
      }
      // The clip's recording: decode at its own (local) seconds, compose at AXIS seconds.
      const recording = clipSource({ ...segment, sourceId: segment.sourceId ?? null }, joinedRefs);
      const batch: { i: number; t: number; sourceTime: number }[] = [];
      while (i < times.length) {
        const next = locateTimelineTime(plan, times[i]);
        if (!next || next.segment !== segment) break;
        batch.push({ i, t: times[i], sourceTime: next.sourceTime });
        i++;
      }
      const sink = sinks.get(recording.key);
      if (!sink) throw new Error("source has no video track");
      let k = 0;
      const localTimes = batch.map((b) => b.sourceTime - recording.offset);
      // The webcam frame on screen at each sampled time, read in step with the screen's.
      const webcamFrames = webcams.get(recording.key)?.framesAt(localTimes) ?? null;
      try {
        for await (const decoded of sink.canvasesAtTimestamps(localTimes)) {
          // The frame's own timestamp is local to its file: moved to the axis for the composer.
          const wrapped = decoded
            ? { ...decoded, timestamp: decoded.timestamp + recording.offset }
            : null;
          const slot = batch[k++];
          const webcamImage = webcamFrames ? ((await webcamFrames.next()).value ?? null) : null;
          // The slot's own source time picks the webcam frame, its layout and the camera
          // scale alike; it is never before the clip's start (locateTimelineTime).
          const webcamFrame = webcamImage
            ? { image: webcamImage, sourceTs: slot.sourceTime }
            : null;
          // A null = no decodable frame at that time (past the stream's end). The canvas
          // then still holds the previous, already-redacted composition, which is repeated.
          // Over a still screen the decoded frame is an earlier one: its own span keeps its
          // redactions, the zoom crop follows the camera at the slot's time (E9, as the MP4).
          if (!wrapped && still) {
            throw new Error(`gif-worker: no decodable frame at source ${slot.sourceTime}s`);
          }
          if (wrapped) {
            compose.clip(
              wrapped.canvas,
              wrapped.timestamp,
              wrapped.duration,
              slot.t,
              webcamFrame,
              slot.sourceTime,
            );
          }
          yield { i: slot.i, rgba: grab(still) };
        }
      } finally {
        await webcamFrames?.return();
      }
    }
  }

  return { render, canvas: small, full };
}

async function collect(renderer: FrameRenderer, times: number[]): Promise<Uint8ClampedArray[]> {
  const frames: Uint8ClampedArray[] = Array.from({ length: times.length });
  for await (const { i, rgba } of renderer.render(times)) frames[i] = rgba;
  return frames;
}

function evenly(count: number, total: number): number[] {
  if (total <= 1 || count <= 1) return [0];
  const n = Math.min(count, total);
  return Array.from({ length: n }, (_, k) => Math.round((k * (total - 1)) / (n - 1)));
}

async function runEstimate(msg: GifStartMessage, renderer: FrameRenderer): Promise<void> {
  const schedule = gifFrameSchedule(msg.plan.totalDuration, msg.fps);
  const { width, height } = msg.output;
  // Pair k = frames (s, s+1); pair 0 starts at frame 0, which is the file's full frame.
  const starts = evenly(ESTIMATE_PAIRS, Math.max(1, schedule.length - 1));
  const indices = starts.flatMap((s) => [s, Math.min(s + 1, schedule.length - 1)]);
  const frames = await collect(
    renderer,
    indices.map((idx) => schedule[idx].t),
  );
  const colors = buildGlobalPalette(frames);
  const measured: { full: number; diff: number }[] = [];
  for (let k = 0; k < starts.length; k++) {
    measured.push(measureFramePair(frames[2 * k], frames[2 * k + 1], width, height, colors));
  }
  const bytes = estimateGifBytes(
    measured[0].full,
    schedule.length > 1 ? measured.map((m) => m.diff) : [],
    schedule.length,
  );
  post({ type: "estimate", bytes, frameCount: schedule.length });
}

async function runStill(msg: GifStartMessage, renderer: FrameRenderer): Promise<void> {
  if (msg.stillTime === undefined) throw new Error("gif-worker: still mode without a time");
  // One time, one frame: once it yields, the composed result is on `full`; `return()` then
  // runs the generator's cleanup (the webcam frame reader).
  const frames = renderer.render([msg.stillTime], { still: true });
  const first = await frames.next();
  await frames.return(undefined);
  if (first.done) throw new Error("gif-worker: no frame composed");
  const blob = await renderer.full.convertToBlob({ type: "image/png" });
  const data = await blob.arrayBuffer();
  post({ type: "still", data, width: msg.source.width, height: msg.source.height }, [data]);
}

async function runExport(msg: GifStartMessage, renderer: FrameRenderer): Promise<void> {
  const schedule = gifFrameSchedule(msg.plan.totalDuration, msg.fps);
  const { width, height } = msg.output;

  // 1. Shared palette from evenly spaced frames (≈5 % of the progress bar).
  const sampleIdx = evenly(PALETTE_SAMPLES, schedule.length);
  const samples = await collect(
    renderer,
    sampleIdx.map((idx) => schedule[idx].t),
  );
  const colors = buildGlobalPalette(samples);
  post({ type: "progress", fraction: 0.05 });

  // 2. Stream every frame into the writer.
  const writer = new GifStreamWriter(width, height, colors);
  let lastProgressPost = 0;
  let posterSent = false;
  for await (const { i, rgba } of renderer.render(schedule.map((s) => s.t))) {
    writer.addFrame(rgba, schedule[i].delayCs);
    if (!posterSent) {
      posterSent = true;
      const poster = renderer.canvas ? await encodePoster(renderer.canvas) : null;
      if (poster) post({ type: "poster", data: poster }, [poster]);
    }
    if (writer.byteLength > GIF_HARD_CAP_BYTES) throw new TooLargeError("gif over the size cap");
    const now = performance.now();
    if (now - lastProgressPost >= 250) {
      lastProgressPost = now;
      post({ type: "progress", fraction: 0.05 + 0.95 * ((i + 1) / schedule.length) });
    }
  }
  const bytes = writer.finish();
  if (bytes.length > GIF_HARD_CAP_BYTES) throw new TooLargeError("gif over the size cap");
  const data = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length) as ArrayBuffer;
  post({ type: "progress", fraction: 1 });
  post({ type: "done", data, width, height, frameCount: writer.framesWritten }, [data]);
}

/** JPEG of the first GIF frame; null if the platform cannot encode (cosmetic). */
async function encodePoster(canvas: OffscreenCanvas): Promise<ArrayBuffer | null> {
  try {
    const blob = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.7 });
    return await blob.arrayBuffer();
  } catch {
    return null;
  }
}
