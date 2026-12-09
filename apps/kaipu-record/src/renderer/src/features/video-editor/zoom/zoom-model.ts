/**
 * Zoom + privacy data carried by the video scene (see scene.ts). Every time here is
 * SOURCE seconds (position in the original recording), NOT timeline seconds — these
 * describe the content, so a cut earlier in the timeline must not shift them. The
 * timeline UI maps them through `sourceRangeToTimelineBlocks` (source-time.ts).
 */

export type ZoomMode = "follow" | "fixed";

/** Calibrated camera motion (see MOTION_PROFILES); chosen per segment, "smooth" by default. */
export type ZoomMotionPreset = "quick" | "smooth" | "cinematic";

export const ZOOM_MOTION_PRESETS: readonly ZoomMotionPreset[] = ["quick", "smooth", "cinematic"];

export interface ZoomSegment {
  id: string;
  /** Source seconds, inclusive. */
  start: number;
  /** Source seconds, exclusive; end - start >= ZOOM_LIMITS.minSeconds. */
  end: number;
  /** Magnification, ZOOM_LIMITS.minScale–maxScale. */
  scale: number;
  mode: ZoomMode;
  /** Normalized camera CENTER for "fixed"; null for "follow". */
  anchor: { x: number; y: number } | null;
  /** 0 = snappy, 100 = floaty. Legacy slider: maps to `preset` when that is absent. */
  smoothing: number;
  /** Optional motion profile; when absent it is derived from `smoothing` (resolveMotionPreset). */
  preset?: ZoomMotionPreset;
  /** "auto" segments are replaced when detection re-runs; any user edit flips to "manual". */
  origin: "auto" | "manual";
  /** What produced an auto segment (inspector badge); null for hand-made ones. */
  trigger: "click" | "dwell" | null;
}

export const ZOOM_LIMITS = {
  minScale: 1,
  maxScale: 4,
  minSeconds: 1,
  /** Length of a zoom added by hand at the playhead. */
  manualSeconds: 3,
} as const;

/**
 * Defaults shared by the detector, the camera and the scene. They live in this module —
 * the smallest one, with no imports at all — so `scene.ts` can read them without
 * value-importing the detector (which would drag it into the export worker bundle).
 */
export const ZOOM_DEFAULTS = {
  /** Detection sensitivity of a fresh scene, 0–100. */
  sensitivity: 50,
  /** Camera smoothing of a new segment: 0 = snappy, 100 = floaty. */
  smoothing: 70,
} as const;

/** Below this many source pixels of window height, zoomed UI text looks soft. */
export const SHARP_WINDOW_MIN_HEIGHT = 720;

/** True when a zoom of `scale` on a `sourceHeight` px recording upsamples visibly. */
export function isSoftZoom(sourceHeight: number, scale: number): boolean {
  return sourceHeight > 0 && sourceHeight / scale < SHARP_WINDOW_MIN_HEIGHT;
}

/**
 * Timing and follow behaviour of each motion preset. The ramps are the real duration of
 * the zoom-in and zoom-out, inside `[start, end]`: the camera is at rest on both edges.
 */
export const MOTION_PROFILES = {
  quick: {
    rampInSec: 0.7,
    rampOutSec: 0.55,
    inWarp: 0.3,
    outWarp: 0.5,
    followOmega: 7.5,
    deadzone: 0.5,
  },
  smooth: {
    rampInSec: 1.05,
    rampOutSec: 0.8,
    inWarp: 0.3,
    outWarp: 0.5,
    followOmega: 4.5,
    deadzone: 0.58,
  },
  cinematic: {
    rampInSec: 1.35,
    rampOutSec: 1.05,
    inWarp: 0.3,
    outWarp: 0.5,
    followOmega: 3,
    deadzone: 0.65,
  },
} as const satisfies Record<
  ZoomMotionPreset,
  {
    rampInSec: number;
    rampOutSec: number;
    inWarp: number;
    outWarp: number;
    followOmega: number;
    deadzone: number;
  }
>;

export const MAX_RAMP_SHARE = 0.85;

/**
 * The preset a segment moves with. A segment saved before presets existed has none:
 * its legacy `smoothing` slider picks one (< 35 quick, 35..75 smooth, > 75 cinematic).
 */
export function resolveMotionPreset(
  seg: Pick<ZoomSegment, "preset" | "smoothing">,
): ZoomMotionPreset {
  if (seg.preset) return seg.preset;
  if (seg.smoothing < 35) return "quick";
  return seg.smoothing <= 75 ? "smooth" : "cinematic";
}

/**
 * Ramp durations of a segment in seconds. A segment too short for its preset's ramps
 * has both scaled proportionally so they take at most MAX_RAMP_SHARE of it.
 */
export function motionRamps(seg: Pick<ZoomSegment, "preset" | "smoothing" | "start" | "end">): {
  rampIn: number;
  rampOut: number;
} {
  const profile = MOTION_PROFILES[resolveMotionPreset(seg)];
  const sum = profile.rampInSec + profile.rampOutSec;
  const k = Math.min(1, (MAX_RAMP_SHARE * Math.max(0, seg.end - seg.start)) / sum);
  return { rampIn: profile.rampInSec * k, rampOut: profile.rampOutSec * k };
}
