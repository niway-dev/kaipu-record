import { WEBCAM_FPS } from "@shared/webcam-track";
import { isCursorAnimatingAt, prepareCursor, type CursorLayerData } from "../cursor/cursor-model";
import { isCameraMovingAt } from "../zoom/camera-path";
import type { CameraPathMessage } from "./export-messages";
import { cappedSlideFps } from "./frame-rate-cap";
import type { ResolvedExportTarget } from "./export-presets";

export const ANIMATION_FPS = 60;

export function motionLiveOf(
  camera: CameraPathMessage | null,
  cursor: CursorLayerData | null | undefined,
): ((sourceTime: number) => boolean) | undefined {
  const prepared = cursor ? prepareCursor(cursor.track, cursor.settings) : null;
  if (!camera && !prepared) return undefined;
  return (t) =>
    (camera !== null && isCameraMovingAt(camera, t)) ||
    (prepared !== null && isCursorAnimatingAt(prepared, t));
}

export function exportRatesOf(
  preset: Pick<ResolvedExportTarget, "maxFps" | "rampFps">,
  opts: { motion: boolean },
): { fillFps: number; packetCapFps: number | null } {
  const animationCap = preset.rampFps ?? preset.maxFps;
  return {
    fillFps: opts.motion
      ? cappedSlideFps(ANIMATION_FPS, animationCap)
      : Math.min(WEBCAM_FPS, preset.maxFps ?? WEBCAM_FPS),
    packetCapFps: opts.motion ? animationCap : preset.maxFps,
  };
}

export function motionBlurOptionOf(
  planMotionBlur: boolean | undefined,
  fillFps: number,
): { fps: number } | null {
  return planMotionBlur ? { fps: fillFps } : null;
}
