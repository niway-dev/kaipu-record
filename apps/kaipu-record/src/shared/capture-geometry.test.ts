import { describe, expect, it } from "vitest";
import {
  clampFrameToDisplay,
  cropForDisplay,
  cropForSize,
  displayRectToWindowLocal,
  MIN_AREA_SIZE,
  physicalSizeFor,
  toDisplayRelative,
  toGlobal,
  windowOriginOffset,
  windowPointToDisplay,
  ZERO_WINDOW_OFFSET,
  type DisplayLike,
} from "./capture-geometry";

function display(
  bounds: DisplayLike["bounds"],
  scaleFactor = 1,
  workArea: DisplayLike["workArea"] = bounds,
): DisplayLike {
  return { id: 1, bounds, scaleFactor, workArea };
}

const full1080 = { x: 0, y: 0, width: 1920, height: 1080 };

describe("cropForDisplay", () => {
  it("crops 1:1 on a 100% display", () => {
    const crop = cropForDisplay({ width: 1920, height: 1080 }, display(full1080), {
      x: 10,
      y: 10,
      width: 100,
      height: 100,
    });
    expect(crop).toEqual({ x: 10, y: 10, width: 100, height: 100 });
  });

  it("scales a 150% display", () => {
    const d = display({ x: 0, y: 0, width: 1280, height: 720 }, 1.5);
    const crop = cropForDisplay({ width: 1920, height: 1080 }, d, {
      x: 0,
      y: 0,
      width: 100,
      height: 100,
    });
    expect(crop).toEqual({ x: 0, y: 0, width: 150, height: 150 });
  });

  it("scales a Retina 2x display", () => {
    const d = display({ x: 0, y: 0, width: 1440, height: 900 }, 2);
    const crop = cropForDisplay({ width: 2880, height: 1800 }, d, {
      x: 0,
      y: 0,
      width: 100,
      height: 100,
    });
    expect(crop).toEqual({ x: 0, y: 0, width: 200, height: 200 });
  });

  it("uses display-relative rects for a display left of the origin", () => {
    const d = display({ x: -1920, y: 0, width: 1920, height: 1080 });
    const relative = toDisplayRelative({ x: -1000, y: 50, width: 100, height: 100 }, d);
    expect(relative.x).toBe(920);
    const crop = cropForDisplay({ width: 1920, height: 1080 }, d, relative);
    expect(crop).toEqual({ x: 920, y: 50, width: 100, height: 100 });
  });

  it("derives the scale from the returned image when it is smaller than requested", () => {
    const d = display({ x: 0, y: 0, width: 2560, height: 1440 });
    const crop = cropForDisplay({ width: 1920, height: 1080 }, d, {
      x: 800,
      y: 200,
      width: 400,
      height: 400,
    });
    expect(crop).toEqual({ x: 600, y: 150, width: 300, height: 300 });
  });

  it("scales each axis independently when the aspect differs", () => {
    const d = display({ x: 0, y: 0, width: 2000, height: 1000 });
    const crop = cropForDisplay({ width: 1000, height: 800 }, d, {
      x: 100,
      y: 100,
      width: 200,
      height: 200,
    });
    expect(crop).toEqual({ x: 50, y: 80, width: 100, height: 160 });
  });

  it("floors the origin, ceils the size and clamps to the image", () => {
    const d = display({ x: 0, y: 0, width: 1000, height: 1000 });
    const crop = cropForDisplay({ width: 500, height: 500 }, d, {
      x: 3,
      y: 3,
      width: 5,
      height: 5,
    });
    expect(crop).toEqual({ x: 1, y: 1, width: 3, height: 3 });
    const edge = cropForDisplay({ width: 500, height: 500 }, d, {
      x: 995,
      y: 995,
      width: 50,
      height: 50,
    });
    expect(edge.x + edge.width).toBeLessThanOrEqual(500);
    expect(edge.y + edge.height).toBeLessThanOrEqual(500);
    expect(edge.width).toBeGreaterThanOrEqual(1);
  });
});

describe("clampFrameToDisplay", () => {
  it("moves a remembered frame back inside instead of dropping it", () => {
    const clamped = clampFrameToDisplay(
      { x: 1500, y: 900, width: 800, height: 600 },
      display(full1080),
    );
    expect(clamped).toEqual({ x: 1120, y: 480, width: 800, height: 600 });
  });

  it("clamps against a display at a negative origin, in display-relative space", () => {
    const left = display({ x: -1920, y: 0, width: 1920, height: 1080 });
    expect(clampFrameToDisplay({ x: 1500, y: 900, width: 800, height: 600 }, left)).toEqual({
      x: 1120,
      y: 480,
      width: 800,
      height: 600,
    });
    expect(clampFrameToDisplay({ x: -300, y: -50, width: 400, height: 300 }, left)).toEqual({
      x: 0,
      y: 0,
      width: 400,
      height: 300,
    });
  });

  it("shrinks an oversized frame to the work area, respecting its origin", () => {
    const d = display(full1080, 1, { x: 0, y: 25, width: 1920, height: 1055 });
    const clamped = clampFrameToDisplay({ x: 0, y: 0, width: 3000, height: 3000 }, d);
    expect(clamped).toEqual({ x: 0, y: 25, width: 1920, height: 1055 });
  });

  it("never returns less than 1x1", () => {
    const clamped = clampFrameToDisplay({ x: 10, y: 10, width: 0, height: -5 }, display(full1080));
    expect(clamped.width).toBe(1);
    expect(clamped.height).toBe(1);
  });
});

describe("physicalSizeFor", () => {
  it("rounds a fractional product to the nearest integer", () => {
    const d = display({ x: 0, y: 0, width: 1366, height: 768 }, 1.25);
    expect(physicalSizeFor(d)).toEqual({ width: 1708, height: 960 });
  });
});

describe("toGlobal", () => {
  it("is the inverse of toDisplayRelative", () => {
    const d = display({ x: -1920, y: 40, width: 1920, height: 1080 });
    const global = { x: -1000, y: 100, width: 10, height: 20 };
    expect(toGlobal(toDisplayRelative(global, d), d)).toEqual(global);
  });
});

describe("cropForSize — a recording area out of a captured display track", () => {
  it("maps a DIP area on a 2x display to physical pixels of the track", () => {
    expect(
      cropForSize(
        { width: 3024, height: 1964 },
        { width: 1512, height: 982 },
        { x: 100, y: 50, width: 640, height: 360 },
      ),
    ).toEqual({ x: 200, y: 100, width: 1280, height: 720 });
  });

  it("covers every selected pixel on a 150% display (floor the origin, ceil the size)", () => {
    expect(
      cropForSize(
        { width: 2880, height: 1620 },
        { width: 1920, height: 1080 },
        { x: 10, y: 10, width: 101, height: 101 },
      ),
    ).toEqual({ x: 15, y: 15, width: 152, height: 152 });
  });

  it("derives the scale from the track it received, not from a scale factor", () => {
    // A track delivered at half the native size still crops the same region.
    expect(
      cropForSize(
        { width: 1512, height: 982 },
        { width: 1512, height: 982 },
        { x: 100, y: 50, width: 640, height: 360 },
      ),
    ).toEqual({ x: 100, y: 50, width: 640, height: 360 });
  });

  it("is what cropForDisplay uses, so the two never disagree", () => {
    const d = display({ x: 1512, y: 0, width: 1512, height: 982 }, 2);
    const rect = { x: 33, y: 21, width: 400, height: 300 };
    const size = { width: 3024, height: 1964 };
    expect(cropForDisplay(size, d, rect)).toEqual(
      cropForSize(size, { width: 1512, height: 982 }, rect),
    );
  });

  it("names a 64 DIP minimum for a recording area", () => {
    expect(MIN_AREA_SIZE).toBe(64);
  });
});

describe("window origin offset", () => {
  const displayBounds = { x: 0, y: 0, width: 1920, height: 1080 };

  it("is zero when the window sits on the display origin", () => {
    expect(windowOriginOffset(displayBounds, displayBounds)).toEqual(ZERO_WINDOW_OFFSET);
  });

  it("is positive when the OS pushes the window below a menu bar", () => {
    const actual = { x: 0, y: 38, width: 1920, height: 1042 };
    expect(windowOriginOffset(actual, displayBounds)).toEqual({ x: 0, y: 38 });
  });

  it("is invariant to a display placed left of or above the primary", () => {
    const left = { x: -2560, y: 0, width: 2560, height: 1440 };
    const clamped = { x: -2560, y: 25, width: 2560, height: 1415 };
    expect(windowOriginOffset(clamped, left)).toEqual({ x: 0, y: 25 });
    const above = { x: 100, y: -1080, width: 1920, height: 1080 };
    expect(windowOriginOffset({ ...above, x: 100, y: -1042 }, above)).toEqual({ x: 0, y: 38 });
  });

  it("falls back to zero on a non-finite measurement", () => {
    const actual = { x: Number.NaN, y: Number.POSITIVE_INFINITY };
    expect(windowOriginOffset(actual, displayBounds)).toEqual({ x: 0, y: 0 });
  });

  it("translates a display-relative rect into window-local coordinates", () => {
    const rect = { x: 200, y: 150, width: 800, height: 400 };
    expect(displayRectToWindowLocal(rect, { x: 0, y: 38 })).toEqual({
      x: 200,
      y: 112,
      width: 800,
      height: 400,
    });
  });

  it("translates a window-local point into display-relative DIP", () => {
    expect(windowPointToDisplay({ x: 10, y: 112 }, { x: 0, y: 38 })).toEqual({ x: 10, y: 150 });
  });

  it("round-trips rects and points for any offset", () => {
    const offsets = [
      { x: 0, y: 0 },
      { x: 0, y: 38 },
      { x: -12, y: 25 },
      { x: 7.5, y: -3.25 },
    ];
    const rects = [
      { x: 0, y: 0, width: 100, height: 100 },
      { x: 200, y: 150, width: 800, height: 400 },
      { x: -50, y: -20, width: 64, height: 64 },
    ];
    for (const offset of offsets) {
      for (const rect of rects) {
        const local = displayRectToWindowLocal(rect, offset);
        expect(windowPointToDisplay(local, offset)).toEqual({ x: rect.x, y: rect.y });
        expect({
          ...windowPointToDisplay(local, offset),
          width: local.width,
          height: local.height,
        }).toEqual(rect);
      }
    }
  });
});
