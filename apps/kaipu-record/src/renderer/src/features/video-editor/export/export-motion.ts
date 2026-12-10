import { isCursorAnimatingAt, prepareCursor, type CursorLayerData } from "../cursor/cursor-model";
import { isCameraMovingAt } from "../zoom/camera-path";
import type { CameraPathMessage } from "./export-messages";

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
