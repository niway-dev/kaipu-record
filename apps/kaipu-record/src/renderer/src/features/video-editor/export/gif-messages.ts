import type { CursorLayerData } from "../cursor/cursor-model";
/**
 * Message contracts between the renderer (`use-gif-export.ts`) and `gif-worker.ts`
 * (NIW2-217). Mirrors export-messages.ts; cancellation is `worker.terminate()`.
 */
import type { CameraPathMessage, ExportStartMessage, WebcamTrackMessage } from "./export-messages";
import type { ExportPlan } from "./export-plan";

/** GIF frame rates offered in the export sheet. 30 fps is ruled out (browser delay clamp). */
export type GifFps = 10 | 15;
/** GIF widths offered in the export sheet (never wider than the source). */
/**
 * GIF export is on hold (owner, 2026-10-13): the export sheet hides the format choice and
 * offers MP4 only. The pipeline stays; flip this to bring GIF back (see NIW2-217, NIW2-371).
 */
export const GIF_EXPORT_ENABLED = false;

export const GIF_WIDTHS = [480, 640, 800] as const;
export type GifWidth = (typeof GIF_WIDTHS)[number];
export const GIF_FPS_OPTIONS: readonly GifFps[] = [10, 15];

/** Output limits (FR 7, FR 8, IPC cap). */
export const GIF_MAX_DURATION_S = 30;
export const GIF_MIN_DURATION_S = 0.5;
export const GIF_WARN_BYTES = 10 * 1024 * 1024;
/** Mirrors `GIF_MAX_BYTES` in the main process (`src/main/library/gif-save.ts`). */
export const GIF_HARD_CAP_BYTES = 64 * 1024 * 1024;

export interface GifStartMessage {
  type: "start";
  /**
   * "estimate" encodes a handful of sampled frames; "export" encodes the whole range;
   * "still" (NIW2-764) composes ONE frame at `stillTime` and returns it as a PNG, with no
   * palette and no GIF downscale (`output` is ignored, the PNG is `source` sized).
   */
  mode: "estimate" | "export" | "still";
  /** Still mode only: the timeline time of the frame, inside the (unsliced) `plan`. */
  stillTime?: number;
  /** The opened recording's file; null when no frame reads it (a still over a joined clip). */
  sourceBlob: Blob | null;
  /** The plan already sliced to the range and rebased to 0 (`sliceExportPlan`). */
  plan: ExportPlan;
  /** Overlay bitmaps rasterized at SOURCE size, like the MP4 export. */
  overlays: Array<{ overlayId: string; bitmap: ImageBitmap }>;
  slides: Array<{ assetId: string; bitmap: ImageBitmap }>;
  /** Floating-image bitmaps (`plan.floating`), separate from `slides`; absent: none. */
  mediaImages?: Array<{ assetId: string; bitmap: ImageBitmap }>;
  /** Frames are composed at source size (identical geometry to the MP4)… */
  source: { width: number; height: number };
  /** …then downsampled once to the GIF size. */
  output: { width: number; height: number };
  fps: GifFps;
  camera: CameraPathMessage | null;
  cursor?: CursorLayerData | null;
  /** The webcam file, as for the MP4 export; null without a webcam layer. */
  webcam: WebcamTrackMessage | null;
  /**
   * The joined recordings (features/video-editor-timeline) the plan's clips read, each with its
   * start on the source
   * axis; `[]` for a scene without joins. Same shape as the MP4 export's.
   */
  joined: ExportStartMessage["joined"];
}

export type GifWorkerMessage =
  | { type: "estimate"; bytes: number; frameCount: number }
  | { type: "progress"; fraction: number }
  /** As for the MP4 export: the GIF goes on without the webcam layer; the renderer logs it. */
  | { type: "webcam-error"; message: string }
  /** JPEG of the first composed GIF frame (transferable). */
  | { type: "poster"; data: ArrayBuffer }
  | {
      type: "done";
      /** The complete GIF file (transferable). */
      data: ArrayBuffer;
      width: number;
      height: number;
      /** Frames in the file, after folding unchanged ones into the previous delay. */
      frameCount: number;
    }
  /** Still mode: the composed frame as a PNG (transferable), at the source size. */
  | { type: "still"; data: ArrayBuffer; width: number; height: number }
  | { type: "error"; message: string; code?: "too-large" };
