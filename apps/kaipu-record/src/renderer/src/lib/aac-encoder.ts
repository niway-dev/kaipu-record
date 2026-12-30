// Why AAC needs a fallback: desktop/recording-pipeline, Decisions.
import { canEncodeAudio, type MediaStreamAudioTrackSource } from "mediabunny";

export type AacEncoderKind = "platform" | "software";

let pending: Promise<AacEncoderKind> | null = null;

/**
 * Makes `codec: "aac"` usable. A window and a worker have their own mediabunny, so each one calls
 * it. Never rejects: without an encoder the audio source reports the codec itself.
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
  // Dynamic: windows with a platform encoder must not load the 1.1 MB chunk.
  const { registerAacEncoder } = await import("@mediabunny/aac-encoder");
  registerAacEncoder();
  console.info("[aac] no platform AAC encoder; using the software one");
  return "software";
}

const STOCK_QUEUE_LIMIT = 8;
// 3 s of 10 ms samples.
const SOFTWARE_QUEUE_LIMIT = 300;

/** Raises mediabunny's drop limit (private): desktop/recording-pipeline, Decisions. */
export function holdAudioWhileEncoderStarts(source: MediaStreamAudioTrackSource): void {
  const encoder = (source as unknown as { _encoder?: { getQueueSize?: () => number } })._encoder;
  if (typeof encoder?.getQueueSize !== "function") {
    console.warn("[aac] mediabunny's audio queue changed; the start of the audio may be silent");
    return;
  }
  const waiting = encoder.getQueueSize.bind(encoder);
  encoder.getQueueSize = () => Math.max(0, waiting() - (SOFTWARE_QUEUE_LIMIT - STOCK_QUEUE_LIMIT));
}
