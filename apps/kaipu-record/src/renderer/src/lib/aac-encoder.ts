/**
 * AAC for the platforms whose WebCodecs cannot encode it.
 *
 * Every MP4 Kaipu writes carries AAC, and Chromium only encodes AAC through the operating
 * system: AudioToolbox on macOS, Media Foundation on Windows. On Linux there is nothing to call,
 * so `AudioEncoder` refuses `mp4a.40.2` and any recording or export with sound fails. There,
 * mediabunny gets a WASM encoder (FFmpeg's AAC-LC) instead.
 *
 * The check is the encoder itself, not `process.platform`: a Windows "N" edition without the
 * media pack is in the same position, and a platform encoder is never replaced where it works.
 */
import { canEncodeAudio, type MediaStreamAudioTrackSource } from "mediabunny";

/** Which encoder `codec: "aac"` now reaches in this realm. */
export type AacEncoderKind = "platform" | "software";

let pending: Promise<AacEncoderKind> | null = null;

/**
 * Makes `codec: "aac"` usable in this realm; await it before creating an audio source. A window
 * and a worker are separate realms with their own mediabunny, so each one calls it.
 *
 * Never rejects. If the fallback cannot load, the audio source reports the unsupported codec
 * through the caller's own error path.
 */
export function ensureAacEncoder(): Promise<AacEncoderKind> {
  pending ??= registerWhenMissing().catch((error: unknown) => {
    pending = null; // the next recording or export tries again
    console.warn("[aac] the software AAC encoder could not be loaded", error);
    return "platform";
  });
  return pending;
}

async function registerWhenMissing(): Promise<AacEncoderKind> {
  if (await canEncodeAudio("aac")) return "platform";
  // Dynamic, so a window with a platform encoder never reads this 1.1 MB chunk. A worker is
  // bundled as one file and carries it inline (`renderer.worker` in electron.vite.config.ts).
  const { registerAacEncoder } = await import("@mediabunny/aac-encoder");
  registerAacEncoder();
  console.info("[aac] no platform AAC encoder; using the software one");
  return "software";
}

/** Samples mediabunny lets wait for a live track's encoder before it drops new ones. */
const STOCK_QUEUE_LIMIT = 8;
/** 3 s of the 10 ms samples Chromium delivers. */
const SOFTWARE_QUEUE_LIMIT = 300;

/**
 * Keeps the start of a live take when the software encoder is in use.
 *
 * mediabunny replaces a sample with silence once 8 are waiting (80 ms), and the software encoder
 * only starts its worker and compiles its WASM when the first sample arrives, which takes longer
 * than that. mediabunny has no option for the limit, so this raises it on the source itself.
 * Without the private field the take still records, with the hole at its start.
 */
export function holdAudioWhileEncoderStarts(source: MediaStreamAudioTrackSource): void {
  const encoder = (source as unknown as { _encoder?: { getQueueSize?: () => number } })._encoder;
  if (typeof encoder?.getQueueSize !== "function") {
    console.warn("[aac] mediabunny's audio queue changed; the start of the audio may be silent");
    return;
  }
  const waiting = encoder.getQueueSize.bind(encoder);
  encoder.getQueueSize = () => Math.max(0, waiting() - (SOFTWARE_QUEUE_LIMIT - STOCK_QUEUE_LIMIT));
}
