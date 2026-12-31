import { canEncodeVideo } from "mediabunny";

/** `prefer-hardware` is not a hint: desktop/recording-pipeline, Decisions. */
export async function recordingAcceleration(video: {
  width: number;
  height: number;
  bitrate: number;
}): Promise<"prefer-hardware" | "no-preference"> {
  const hardware = await canEncodeVideo("avc", {
    ...video,
    hardwareAcceleration: "prefer-hardware",
    latencyMode: "realtime",
  }).catch(() => false);
  return hardware ? "prefer-hardware" : "no-preference";
}
