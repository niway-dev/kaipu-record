/**
 * Calls `onTime(sourceSeconds)` for every presented video frame and after every seek,
 * WITHOUT re-rendering React. Preview layers that depend on source time (camera
 * transform, redaction visibility, camera box) write to the DOM from this callback.
 *
 * `requestVideoFrameCallback` gives the exact media time of the frame on screen, so the
 * camera and redactions change on the same frame the picture does — a redaction that
 * appeared one rAF late would flash the secret. `seeked`/`timeupdate` cover paused
 * scrubbing and environments without rVFC (jsdom).
 *
 * Two effects on purpose. The subscription depends only on the element: `onTime` is held
 * in a ref (it is a new closure on every render) and `trigger` is NOT a dependency of
 * it. If it were, a camera-box drag — which produces a new camera path per pointermove —
 * would cancel and re-request the frame callback dozens of times a second, and a
 * cancel/request pair straddling a presented frame simply loses that frame. The second
 * effect is the whole point of `trigger`: re-apply the CURRENT callback at once, so a
 * new path reaches the DOM without waiting for the next frame.
 *
 * `animate` is for layers that move on their own over a still picture (the camera, the
 * cursor): while playing, a display-refresh loop also applies `currentTime`, because a
 * change-driven recording presents no frame for seconds and rVFC stays silent. The loop runs
 * only while playing, and the time it reports never goes backwards until a seek. Redactions
 * leave it off: they must follow the presented frame, not the clock.
 */
import { useEffect, useRef } from "react";
import type { FrameSource } from "./playback-media";

export function useVideoFrameClock(
  /** A `<video>`, or the preview's `MediaSwitch`: either way `currentTime` and `mediaTime` are
   *  AXIS seconds (ADR 0058), and the switch drops frames of a recording that is not on screen.
   *  The switch also reports `presentedTime`, the frame on screen while a switch is pending. */
  videoRef: React.RefObject<FrameSource | null>,
  onTime: (sourceSeconds: number) => void,
  /** Re-run the callback immediately when this value changes (e.g. a new camera path). */
  trigger?: unknown,
  options: { animate?: boolean } = {},
): void {
  const animate = options.animate ?? false;
  const callback = useRef(onTime);
  callback.current = onTime;

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    // The frame on screen, which a switch with a pending recording keeps apart from `currentTime`.
    const shownTime = (): number => video.presentedTime ?? video.currentTime;
    const playing = (): boolean => video.paused === false && video.ended !== true;
    let floor = -Infinity;
    const apply = (t: number): void => {
      if (animate && playing()) {
        floor = Math.max(floor, t);
        callback.current(floor);
      } else {
        floor = -Infinity;
        callback.current(t);
      }
    };
    apply(shownTime());
    let stopped = false;
    let handle = 0;
    let frameSeen = false;
    let tick = 0;
    const loop = (): void => {
      tick = 0;
      if (stopped || !playing()) return;
      if (frameSeen) frameSeen = false;
      else apply(shownTime());
      tick = requestAnimationFrame(loop);
    };
    const startLoop = (): void => {
      if (animate && !stopped && !tick && playing()) tick = requestAnimationFrame(loop);
    };
    const stopLoop = (): void => {
      if (tick) cancelAnimationFrame(tick);
      tick = 0;
    };
    const request = video.requestVideoFrameCallback?.bind(video);
    const cancel = video.cancelVideoFrameCallback?.bind(video);
    const onFrame: VideoFrameRequestCallback = (_now, metadata) => {
      if (stopped) return;
      frameSeen = true;
      apply(metadata.mediaTime);
      handle = request!(onFrame);
    };
    if (request) handle = request(onFrame);
    const onTimeUpdate = (): void => apply(shownTime());
    const onSeek = (): void => {
      floor = -Infinity;
      apply(shownTime());
    };
    const onPlay = (): void => startLoop();
    const onStop = (): void => {
      stopLoop();
      floor = -Infinity;
    };
    video.addEventListener("seeked", onSeek);
    video.addEventListener("timeupdate", onTimeUpdate);
    video.addEventListener("play", onPlay);
    video.addEventListener("playing", onPlay);
    video.addEventListener("pause", onStop);
    video.addEventListener("ended", onStop);
    startLoop();
    // A switch of recording moves the picture, the cursor and the webcam to other data with
    // no seek on a paused preview (a primed element only starts showing): apply at once.
    const stopWatching = video.onActiveChange?.(onSeek);
    return () => {
      stopped = true;
      stopLoop();
      if (cancel) cancel(handle);
      video.removeEventListener("seeked", onSeek);
      video.removeEventListener("timeupdate", onTimeUpdate);
      video.removeEventListener("play", onPlay);
      video.removeEventListener("playing", onPlay);
      video.removeEventListener("pause", onStop);
      video.removeEventListener("ended", onStop);
      stopWatching?.();
    };
  }, [videoRef, animate]);

  // Live updates land here, not in the subscription above: same loop, fresh callback.
  useEffect(() => {
    const video = videoRef.current;
    if (video) callback.current(video.presentedTime ?? video.currentTime);
  }, [videoRef, trigger]);
}
