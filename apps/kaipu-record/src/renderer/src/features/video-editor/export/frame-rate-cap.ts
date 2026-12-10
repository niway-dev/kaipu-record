/**
 * The export's frame-rate cap (NIW2-218 quality tiers). Pure and DOM-free: the export
 * worker imports it.
 *
 * The output timeline is cut into slots of `1 / maxFps` seconds, and each frame goes to its
 * NEAREST slot; the first frame in a slot is kept and later ones are dropped. So the output
 * carries at most `maxFps` frames a second, and a source at any rate lands on it: 48 fps
 * keeps every other frame, 30 fps keeps four in five, 60 fps two in five. Frames flagged as
 * ramp use the slots of `max(rampFps, maxFps)` instead, so an animation keeps its cadence and
 * the output can exceed `maxFps` while one plays.
 *
 * Kept frames stay monotonic, and each one lasts until the next (the muxer derives sample
 * durations from timestamp deltas), so the timeline length is unchanged.
 */
export interface FrameRateCap {
  /**
   * True when the frame at output time `outTs` (seconds) should be encoded. `ramp` marks a
   * frame of an animation (camera or cursor motion), which keeps the cap's ramp rate.
   */
  keep(outTs: number, ramp?: boolean): boolean;
}

const SLOT_EPSILON = 1e-6;

/** Nearest slot of `slotFps`; a tie goes to the earlier slot. */
function slotOf(outTs: number, slotFps: number): number {
  return Math.ceil(outTs * slotFps - 0.5 - SLOT_EPSILON);
}

/** null keeps every frame. `rampFps` is the rate of the frames that `keep` flags as ramp. */
export function createFrameRateCap(
  maxFps: number | null,
  rampFps: number | null = null,
): FrameRateCap {
  if (maxFps === null || maxFps <= 0) return { keep: () => true };
  let last: { ts: number; slotFps: number } | null = null;
  return {
    keep(outTs, ramp = false) {
      const slotFps = ramp && rampFps !== null ? Math.max(rampFps, maxFps) : maxFps;
      const grid = last ? Math.max(slotFps, last.slotFps) : slotFps;
      if (last && slotOf(outTs, grid) <= slotOf(last.ts, grid)) return false;
      if (last && outTs - last.ts <= 0.5 / slotFps + SLOT_EPSILON / slotFps) return false;
      last = { ts: outTs, slotFps };
      return true;
    },
  };
}

/** Slides are synthesized frames: generate them at the cap rather than drop them. */
export function cappedSlideFps(slideFps: number, maxFps: number | null): number {
  return maxFps !== null && maxFps > 0 ? Math.min(slideFps, maxFps) : slideFps;
}
