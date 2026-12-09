/** Pure, source-time cursor model shared by preview and both export workers. */
import {
  isOnDisplay,
  lastIndexAtOrBefore,
  sampleCursor,
  type CursorTrack,
} from "@shared/cursor-track";
import { canOverlayRecordedCursor, type CursorPixelProvenance } from "@shared/native-capture";
import type { CameraState } from "../zoom/camera-path";
import { cropRect } from "../zoom/camera-path";
import type { Redaction } from "../privacy/redaction";
import { smoothCursorTrack } from "./smooth-cursor-track";

export interface CursorSettings {
  visible: boolean;
  style: "arrow" | "dot" | "spotlight";
  /** Size in pixels on a 1080-high output at 1x; it grows gently with camera magnification.
   * The inspector moves it on a logarithmic scale (`cursorSizeToSlider`). */
  size: number;
  smoothing: number;
  clickEffect: "none" | "circle" | "ripple";
  clickBounce: boolean;
  idleHide: boolean;
}
export const CURSOR_SIZE_MIN = 16;
export const CURSOR_SIZE_MAX = 240;
export const DEFAULT_CURSOR: Readonly<CursorSettings> = Object.freeze({
  visible: true,
  style: "arrow",
  size: 38,
  smoothing: 50,
  clickEffect: "ripple",
  clickBounce: true,
  idleHide: false,
});
/** Slider position 0–100 ↔ size. Each step grows the cursor by the same ratio, so the
 * large end is noticeably larger instead of crawling a few pixels at a time. */
export function cursorSizeToSlider(size: number): number {
  const clamped = Math.max(CURSOR_SIZE_MIN, Math.min(CURSOR_SIZE_MAX, size));
  return (100 * Math.log(clamped / CURSOR_SIZE_MIN)) / Math.log(CURSOR_SIZE_MAX / CURSOR_SIZE_MIN);
}
export function cursorSliderToSize(position: number): number {
  const p = Math.max(0, Math.min(100, position)) / 100;
  return Math.round(CURSOR_SIZE_MIN * (CURSOR_SIZE_MAX / CURSOR_SIZE_MIN) ** p);
}
export function parseCursorSettings(raw: unknown): CursorSettings {
  if (!raw || typeof raw !== "object") return { ...DEFAULT_CURSOR };
  const r = raw as Record<string, unknown>;
  const num = (key: string, min: number, max: number, fallback: number): number =>
    typeof r[key] === "number" && Number.isFinite(r[key])
      ? Math.max(min, Math.min(max, r[key] as number))
      : fallback;
  return {
    visible: typeof r.visible === "boolean" ? r.visible : DEFAULT_CURSOR.visible,
    style: r.style === "dot" || r.style === "spotlight" ? r.style : "arrow",
    size: num("size", CURSOR_SIZE_MIN, CURSOR_SIZE_MAX, DEFAULT_CURSOR.size),
    smoothing: num("smoothing", 0, 100, DEFAULT_CURSOR.smoothing),
    clickEffect:
      r.clickEffect === "none" || r.clickEffect === "circle" || r.clickEffect === "ripple"
        ? r.clickEffect
        : DEFAULT_CURSOR.clickEffect,
    clickBounce: typeof r.clickBounce === "boolean" ? r.clickBounce : DEFAULT_CURSOR.clickBounce,
    idleHide: typeof r.idleHide === "boolean" ? r.idleHide : DEFAULT_CURSOR.idleHide,
  };
}
export interface CursorLayerData {
  track: CursorTrack;
  settings: CursorSettings;
}
export function cursorLayerData(
  capture: { cursorPixels?: CursorPixelProvenance } | null | undefined,
  track: CursorTrack | null,
  settings: CursorSettings = DEFAULT_CURSOR,
): CursorLayerData | null {
  return canOverlayRecordedCursor(capture) ? overlayLayerData(track, settings) : null;
}
/** For a track whose eligibility was already decided per recording (`axisOverlayTrack`). */
export function overlayLayerData(
  track: CursorTrack | null,
  settings: CursorSettings = DEFAULT_CURSOR,
): CursorLayerData | null {
  return track?.t.length ? { track, settings } : null;
}
export function cameraSmoothing(cursor: CursorLayerData | null): number {
  return cursor?.settings.visible ? cursor.settings.smoothing : DEFAULT_CURSOR.smoothing;
}
const CLICK_EFFECT_MS = 500;
const PRESS_MS = 55;
const RECOVER_MS = 185;
const CLICK_BOUNCE_MS = PRESS_MS + RECOVER_MS;
const PRESS_DEPTH = 0.16;
const BACK_OVERSHOOT = 1.70158;
const TILT_LIMIT = (12 * Math.PI) / 180;
const TILT_PER_WIDTH_PER_SECOND = (6 * Math.PI) / 180;
const TILT_WINDOW_MS = 60;
const SIZE_GAIN_PER_SCALE = 0.12;
const SIZE_GAIN_CAP = 1.25;

function pressScale(age: number): number {
  if (age >= CLICK_BOUNCE_MS) return 1;
  if (age < PRESS_MS) return 1 - PRESS_DEPTH * (1 - (1 - age / PRESS_MS) ** 3);
  const u = (age - PRESS_MS) / RECOVER_MS - 1;
  const recovery = 1 + (BACK_OVERSHOOT + 1) * u ** 3 + BACK_OVERSHOOT * u ** 2;
  return 1 - PRESS_DEPTH + PRESS_DEPTH * recovery;
}
const POINTER_STEP_MS = 1000 / 60;
const POINTER_MOVE_EPSILON = 0.01 / 2560;
/** Radians: a tilt below 0.1 degree is not visible, so it does not keep the export fill on. */
const TILT_VISIBLE_EPSILON = (0.1 * Math.PI) / 180;

export interface CursorFrame {
  x: number;
  y: number;
  size: number;
  style: CursorSettings["style"];
  bounce: number;
  /** Radians, clockwise about the hotspot. */
  tilt: number;
  click: null | { x: number; y: number; progress: number; effect: "circle" | "ripple" };
}
/** Precompute the smoothed track and last movement times ONCE per settings/track.
 * Sampling never depends on playback history, seek direction, frame rate or cut order. */
export function prepareCursor(track: CursorTrack, settings: CursorSettings) {
  const moved = track.t.slice();
  const n = track.t.length;
  let movementAnchor = 0;
  for (let i = 1; i < n; i++) {
    if (
      Math.hypot(track.x[i] - track.x[movementAnchor], track.y[i] - track.y[movementAnchor]) <
      0.0005
    )
      moved[i] = moved[i - 1];
    else movementAnchor = i;
  }
  const filtered = smoothCursorTrack(track, settings.smoothing);
  const clicks = track.clicksAvailable ? track.clicks : [];
  const clickTimes = clicks.map((c) => c.t);
  const tiltAt = (t: number, cropWidth: number): number => {
    const before = sampleCursor(filtered, t - TILT_WINDOW_MS / 2);
    const after = sampleCursor(filtered, t + TILT_WINDOW_MS / 2);
    if (!before || !after || !isOnDisplay(before) || !isOnDisplay(after)) return 0;
    const widthsPerSecond = (after.x - before.x) / cropWidth / (TILT_WINDOW_MS / 1000);
    return Math.max(-TILT_LIMIT, Math.min(TILT_LIMIT, widthsPerSecond * TILT_PER_WIDTH_PER_SECOND));
  };
  const frameAt = (
    sourceSeconds: number,
    camera: CameraState,
    width: number,
    height: number,
    redactions: Redaction[] = [],
  ): CursorFrame | null => {
    const t = sourceSeconds * 1000;
    if (
      !settings.visible ||
      !track.t.length ||
      t < 0 ||
      (track.truncatedAtMs !== undefined && t >= track.truncatedAtMs)
    )
      return null;
    const raw = sampleCursor(track, t),
      p = sampleCursor(filtered, t);
    if (!raw || !p || !isOnDisplay(raw) || !isOnDisplay(p)) return null;
    const i = lastIndexAtOrBefore(track.t, t);
    const covered = (ms: number): boolean =>
      redactions.some((r) => ms / 1000 >= r.start && ms / 1000 <= r.end);
    const ci = lastIndexAtOrBefore(clickTimes, t);
    const click = ci >= 0 && !covered(clicks[ci].t) ? clicks[ci] : null;
    const age = click ? t - click.t : Infinity;
    if (settings.idleHide && t - Math.max(moved[Math.max(0, i)], click?.t ?? -Infinity) >= 1500)
      return null;
    const crop = cropRect(camera);
    const project = (point: { x: number; y: number }) => ({
      x: ((point.x - crop.x) / crop.w) * width,
      y: ((point.y - crop.y) / crop.h) * height,
    });
    const at = project(p);
    if (at.x < 0 || at.x > width || at.y < 0 || at.y > height) return null;
    // Privacy wins: suppress the entire layer while a redaction overlaps this source
    // instant. Neither pointer motion nor click locations can disclose hidden content.
    if (redactions.some((r) => sourceSeconds >= r.start && sourceSeconds <= r.end)) return null;
    const effect = settings.clickEffect;
    const magnification = Math.min(SIZE_GAIN_CAP, 1 + SIZE_GAIN_PER_SCALE * (camera.scale - 1));
    return {
      ...at,
      size: (settings.size * height * Math.max(1, magnification)) / 1080,
      style: settings.style,
      bounce: settings.clickBounce ? pressScale(age) : 1,
      tilt: settings.style === "arrow" ? tiltAt(t, crop.w) : 0,
      click:
        click && age < CLICK_EFFECT_MS && effect !== "none" && isOnDisplay(click)
          ? { ...project(click), progress: age / CLICK_EFFECT_MS, effect }
          : null,
    };
  };
  const animatingAt = (sourceSeconds: number): boolean => {
    const t = sourceSeconds * 1000;
    if (
      !settings.visible ||
      !track.t.length ||
      t < 0 ||
      (track.truncatedAtMs !== undefined && t >= track.truncatedAtMs)
    )
      return false;
    const now = sampleCursor(filtered, t);
    if (!now || !isOnDisplay(now)) return false;
    const ci = lastIndexAtOrBefore(clickTimes, t);
    const click = ci >= 0 ? clicks[ci] : null;
    const age = click ? t - click.t : Infinity;
    if (settings.clickEffect !== "none" && age < CLICK_EFFECT_MS && isOnDisplay(click!))
      return true;
    if (settings.clickBounce && age < CLICK_BOUNCE_MS) return true;
    if (settings.style === "arrow" && Math.abs(tiltAt(t, 1)) > TILT_VISIBLE_EPSILON) return true;
    const before = sampleCursor(filtered, t - POINTER_STEP_MS);
    return (
      !!before &&
      isOnDisplay(before) &&
      Math.hypot(now.x - before.x, now.y - before.y) > POINTER_MOVE_EPSILON
    );
  };
  return Object.assign(frameAt, { animatingAt });
}

export type PreparedCursor = ReturnType<typeof prepareCursor>;

export function isCursorAnimatingAt(prepared: PreparedCursor, sourceSeconds: number): boolean {
  return prepared.animatingAt(sourceSeconds);
}
/** The exact same Canvas2D painter runs in the editor and export. No source pixels read. */
export function drawCursor(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  frame: CursorFrame | null,
): void {
  if (!frame) return;
  ctx.save();
  if (frame.click) {
    // A dark band under a white one stays visible on light and dark screens alike.
    const c = frame.click;
    const radius = frame.size * (c.effect === "ripple" ? 0.35 + 0.65 * c.progress : 0.6);
    const fade = 1 - c.progress;
    ctx.beginPath();
    ctx.arc(c.x, c.y, radius, 0, Math.PI * 2);
    if (c.effect === "circle") {
      ctx.globalAlpha = fade * 0.35;
      ctx.fillStyle = "#18181b";
      ctx.fill();
    }
    ctx.globalAlpha = fade * 0.55;
    ctx.strokeStyle = "#18181b";
    ctx.lineWidth = Math.max(2, frame.size / 7);
    ctx.stroke();
    ctx.globalAlpha = fade * 0.95;
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = Math.max(1, frame.size / 16);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
  // Soft drop shadow in output pixels (shadow sizes ignore the transform below).
  ctx.shadowColor = "rgba(0, 0, 0, 0.35)";
  ctx.shadowBlur = Math.max(1, frame.size * 0.12);
  ctx.shadowOffsetY = Math.max(1, frame.size * 0.04);
  ctx.translate(frame.x, frame.y);
  ctx.rotate(frame.tilt);
  ctx.scale(frame.size * frame.bounce, frame.size * frame.bounce);
  ctx.lineJoin = "round";
  ctx.beginPath();
  if (frame.style === "spotlight") {
    ctx.arc(0, 0, 1.25, 0, Math.PI * 2);
    ctx.fillStyle = "#ffdc58";
    ctx.globalAlpha = 0.45;
    ctx.fill();
    ctx.restore();
    return;
  }
  if (frame.style === "arrow") {
    // The macOS arrow: black body, white rim. Hotspot at the tip (0, 0); 1 unit = height.
    ctx.moveTo(0, 0);
    ctx.lineTo(0, 0.84);
    ctx.lineTo(0.21, 0.64);
    ctx.lineTo(0.36, 0.98);
    ctx.lineTo(0.5, 0.92);
    ctx.lineTo(0.36, 0.59);
    ctx.lineTo(0.63, 0.59);
    ctx.closePath();
  } else {
    ctx.arc(0, 0, 0.22, 0, Math.PI * 2);
  }
  // The rim is a wide white stroke under the fill; only its outer half shows.
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = 0.13;
  ctx.stroke();
  ctx.shadowColor = "transparent";
  ctx.fillStyle = "#000000";
  ctx.fill();
  ctx.restore();
}
