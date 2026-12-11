import type { PixelWindow } from "../pixel-buffer";
import type { AreaBounds, ColorAnalysis, LocateTarget } from "./histogram";

/** The color a located target stands for: a group's swatch, or the exact value. */
export function locatedColor(
  analysis: ColorAnalysis | null,
  located: LocateTarget | null,
): number | null {
  if (!analysis || !located) return null;
  if (located.kind === "color") return located.rgb;
  return analysis.groups[located.id]?.rgb ?? null;
}

/** Where the tag on the image goes, as percentages of the image. */
export interface TagPlacement {
  /** Center of the tag, from the image's left edge. */
  left: number;
  /** The edge of the area the tag hangs from: its bottom, or its top when `above`. */
  top: number;
  above: boolean;
}

/** Below this share of the image's height (from the top) an area still has room under it. */
const ROOM_BELOW = 0.9;
/** Keeps the tag's center this far from the side edges, in percent of the image's width. */
const SIDE_MARGIN = 10;

/**
 * The tag sits under the largest area of the located color, centered on it; an area that
 * reaches the bottom of what shows gets the tag above it instead, so it stays on the image.
 * The tag has a fixed size on screen, so only its anchor is in image terms.
 *
 * `window` is the part of the asset that shows (a crop hides the rest, and the tag's parent
 * clips to it): the room below and the side margins are measured against it, and the anchor
 * stays inside it. The result is still a percentage of the whole `width` x `height`, because
 * the tag is positioned over the whole asset. A window with no area counts as no window.
 */
export function tagPlacement(
  bounds: AreaBounds,
  width: number,
  height: number,
  window?: PixelWindow,
): TagPlacement {
  const win =
    window && window.x1 > window.x0 && window.y1 > window.y0
      ? window
      : { x0: 0, y0: 0, x1: width, y1: height };
  const winW = win.x1 - win.x0;
  const winH = win.y1 - win.y0;
  const margin = (SIDE_MARGIN / 100) * winW;
  const center = bounds.x + bounds.w / 2;
  const bottom = bounds.y + bounds.h;
  const above = (bottom - win.y0) / winH > ROOM_BELOW;
  const anchor = Math.min(win.y1, Math.max(win.y0, above ? bounds.y : bottom));
  return {
    left: (Math.min(win.x1 - margin, Math.max(win.x0 + margin, center)) / width) * 100,
    top: (anchor / height) * 100,
    above,
  };
}
