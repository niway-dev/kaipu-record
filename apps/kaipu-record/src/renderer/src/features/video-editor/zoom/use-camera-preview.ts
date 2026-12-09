/**
 * Result view: applies the camera of the current frame to the preview content element
 * as a CSS transform — no re-encode, no React re-render per frame (UI spec rule 6).
 * `enabled = false` (a zoom is being edited, the original is held, a slide is showing)
 * clears the transform so the full original frame is visible.
 */
import { useMemo } from "react";
import type { FrameSource } from "../playback-media";
import { useVideoFrameClock } from "../use-video-frame-clock";
import { type CameraPath, cameraAt } from "./camera-path";
import { cameraTransform } from "./camera-css";

export function useCameraPreview(
  videoRef: React.RefObject<FrameSource | null>,
  contentRef: React.RefObject<HTMLElement | null>,
  path: CameraPath,
  enabled: boolean,
): void {
  const zoomed = useMemo(() => path.scale.some((s) => s > 1), [path]);
  const trigger = useMemo(() => ({ path, enabled, zoomed }), [path, enabled, zoomed]);
  useVideoFrameClock(
    videoRef,
    (t) => {
      const el = contentRef.current;
      if (!el) return;
      const cam = cameraAt(path, t);
      const live = enabled && zoomed;
      el.style.transform = live ? cameraTransform(cam) : "";
      el.style.willChange = live ? "transform" : "";
    },
    trigger,
    { animate: true },
  );
}
