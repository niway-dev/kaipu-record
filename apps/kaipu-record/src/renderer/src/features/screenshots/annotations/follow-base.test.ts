import { describe, expect, it } from "vitest";
import { followBase } from "./follow-base";
import type { Annotation, BlurAnnotation } from "./scene";

// Illustrative numbers: a base placed at (0.1, 0.2) with scale 1 moved to (0.5, 0.2) with scale 2.
const from = { x: 0.1, y: 0.2, w: 1, h: 1 };
const to = { x: 0.5, y: 0.2, w: 2, h: 2 };

const locked: BlurAnnotation = {
  id: "l",
  kind: "blur",
  x: 0.3,
  y: 0.4,
  w: 0.2,
  h: 0.1,
  locked: true,
};
const live: BlurAnnotation = { id: "u", kind: "blur", x: 0.3, y: 0.4, w: 0.2, h: 0.1 };
const arrow: Annotation = {
  id: "a",
  kind: "arrow",
  x1: 0,
  y1: 0,
  x2: 1,
  y2: 1,
  color: "#f00",
  stroke: 1,
  seed: 1,
};

describe("followBase", () => {
  it("leaves a locked blur over an added image where it is: it is baked into that image", () => {
    const overAdded: BlurAnnotation = { ...locked, id: "o", x: 1.3, y: 0.4 };
    // The centre (1.4, 0.45) is off the base (0.1..1.1 by 0.2..1.2).
    expect(followBase([overAdded], from, to)).toBeNull();
    const out = followBase([overAdded, locked], from, to)!;
    expect(out[0]).toBe(overAdded);
    expect((out[1] as BlurAnnotation).x).toBeCloseTo(0.9);
  });

  it("leaves a locked blur whose centre is on an added image that overlaps the base", () => {
    const image: Annotation = {
      id: "i",
      kind: "image",
      assetId: "as",
      x: 0.2,
      y: 0.3,
      w: 0.5,
      h: 0.5,
      pixelWidth: 10,
      pixelHeight: 10,
    };
    // The blur's centre (0.4, 0.45) is on the base and inside the image, which sits above it.
    expect(followBase([image, locked], from, to)).toBeNull();
  });

  it("carries a locked blur with the asset pixels it covers", () => {
    const out = followBase([locked], from, to)!;
    const moved = out[0] as BlurAnnotation;
    // Where it sat inside the old base (0.2, 0.2 of its size) is the same spot in the new one.
    expect(moved.x).toBeCloseTo(0.5 + 0.2 * 2);
    expect(moved.y).toBeCloseTo(0.2 + 0.2 * 2);
    expect(moved.w).toBeCloseTo(0.4);
    expect(moved.h).toBeCloseTo(0.2);
    expect(moved.locked).toBe(true);
  });

  it("leaves unlocked blurs and every other annotation where they are", () => {
    const out = followBase([live, arrow, locked], from, to)!;
    expect(out[0]).toBe(live);
    expect(out[1]).toBe(arrow);
    expect(out[2]).not.toBe(locked);
  });

  it("answers null when no locked blur exists, so the commit stays a placement only", () => {
    expect(followBase([live, arrow], from, to)).toBeNull();
    expect(followBase([], from, to)).toBeNull();
  });

  it("is the identity for an unchanged base, and reversible", () => {
    const same = followBase([locked], from, from)![0] as BlurAnnotation;
    expect(same).toEqual(locked);
    const there = followBase([locked], from, to)!;
    const back = followBase(there, to, from)![0] as BlurAnnotation;
    expect(back.x).toBeCloseTo(locked.x);
    expect(back.w).toBeCloseTo(locked.w);
  });
});
