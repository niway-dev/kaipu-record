/**
 * The webcam file for an export (features/webcam), fetched like the source: only when the plan has
 * a webcam layer and the recording has a webcam track, so a recording without one makes no
 * request and its worker opens no second decoder. A missing file (404: deleted, or never
 * finalized) or a fetch that throws exports without the layer rather than failing the whole
 * export; a throw is handed to `onError` so it still reaches Sentry.
 */
import type { WebcamTrackMeta } from "@shared/webcam-track";
import { mediaUrl } from "@renderer/lib/media-url";
import type { WebcamScene } from "../webcam/webcam-model";
import type { WebcamTrackMessage } from "./export-messages";

/** What the export needs from the recording's webcam track (the sidecar's `webcam`). */
export type ExportWebcamTrack = Pick<WebcamTrackMeta, "startOffsetMs">;

export async function fetchWebcamTrack(
  sourceId: string,
  layer: WebcamScene | null,
  track: ExportWebcamTrack | null | undefined,
  onError?: (error: unknown) => void,
): Promise<WebcamTrackMessage | null> {
  if (!layer || !track) return null;
  try {
    const response = await fetch(mediaUrl("webcam", sourceId));
    if (!response.ok) return null;
    return { blob: await response.blob(), startOffsetMs: track.startOffsetMs };
  } catch (error) {
    onError?.(error);
    return null;
  }
}
