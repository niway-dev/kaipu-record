import { canEncodeVideo } from "mediabunny";

/**
 * Which H.264 encoder a take asks for: the platform's (VideoToolbox, Media Foundation) where
 * there is one, Chromium's own choice where there is not.
 *
 * "prefer-hardware" is not a hint. Without a hardware encoder (Linux today, a Windows VM or PC
 * without one) Chromium refuses the whole configuration, and the take fails instead of falling
 * back to the bundled software H.264. So the preference is only stated once it is known to work.
 */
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
