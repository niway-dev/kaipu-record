import { describe, expect, it } from "vitest";
import { hiddenPixels } from "../pixel-buffer";
import { createColorsAnalyzer, sameRects } from "./colors-client";

describe("createColorsAnalyzer (inline, no Worker)", () => {
  it("forwards progress and returns areas and bounds of a located color", async () => {
    // 10x10: a 5x5 white block in the top-left corner, black elsewhere.
    const width = 10;
    const height = 10;
    const data = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const v = x < 5 && y < 5 ? 255 : 0;
        data.set([v, v, v, 255], (y * width + x) * 4);
      }
    }
    const progress: number[] = [];
    const analyzer = createColorsAnalyzer({ width, height, data }, (d) => progress.push(d));
    await analyzer.analysis;
    expect(progress[progress.length - 1]).toBe(1);
    const located = await analyzer.locate({ kind: "color", rgb: 0xffffff });
    expect(located.matched).toBe(25);
    expect(located.areas).toBe(1);
    expect(located.bounds).toEqual({ x: 0, y: 0, w: 5, h: 5 });
  });
});

describe("createColorsAnalyzer on a cropped base (NIW2-876, AC2)", () => {
  // 8x2: the left half is red, the right half blue. The crop shows only the red half.
  const width = 8;
  const height = 2;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      data.set(x < 4 ? [255, 0, 0, 255] : [0, 0, 255, 255], (y * width + x) * 4);
    }
  }
  const win = { x0: 0, y0: 0, x1: 4, y1: height };

  it("counts only the visible pixels", async () => {
    const analyzer = createColorsAnalyzer({ width, height, data }, undefined, win);
    const analysis = await analyzer.analysis;
    expect(analysis.counted).toBe(8);
    expect(analysis.distinct).toBe(1);
  });

  it("never locates a color that only the cropped-out pixels hold", async () => {
    const analyzer = createColorsAnalyzer({ width, height, data }, undefined, win);
    await analyzer.analysis;
    expect((await analyzer.locate({ kind: "color", rgb: 0x0000ff })).matched).toBe(0);
    expect((await analyzer.locate({ kind: "color", rgb: 0xff0000 })).matched).toBe(8);
  });

  it("leaves the caller's pixels untouched", async () => {
    const before = data.slice();
    const analyzer = createColorsAnalyzer({ width, height, data }, undefined, win);
    await analyzer.analysis;
    expect(data).toEqual(before);
  });
});

describe("createColorsAnalyzer under occluding rects", () => {
  // 8x2: the left half is red, the right half blue. A redaction covers the right half.
  const width = 8;
  const height = 2;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      data.set(x < 4 ? [255, 0, 0, 255] : [0, 0, 255, 255], (y * width + x) * 4);
    }
  }
  const right = [{ x: 0.5, y: 0, w: 0.5, h: 1 }];

  it("counts only the pixels nothing covers", async () => {
    const analyzer = createColorsAnalyzer({ width, height, data }, undefined, undefined, right);
    const analysis = await analyzer.analysis;
    expect(analysis.counted).toBe(8);
    expect(analysis.distinct).toBe(1);
  });

  it("never locates a color that only the covered pixels hold", async () => {
    const analyzer = createColorsAnalyzer({ width, height, data }, undefined, undefined, right);
    await analyzer.analysis;
    expect((await analyzer.locate({ kind: "color", rgb: 0x0000ff })).matched).toBe(0);
    expect((await analyzer.locate({ kind: "color", rgb: 0xff0000 })).matched).toBe(8);
  });

  it("combines with a cropped base's window", async () => {
    // The crop shows columns 2..8; the redaction hides 4..8: only columns 2 and 3 count.
    const win = { x0: 2, y0: 0, x1: 8, y1: height };
    const analyzer = createColorsAnalyzer({ width, height, data }, undefined, win, right);
    expect((await analyzer.analysis).counted).toBe(4);
  });

  it("hides the same pixels as the loupe and the readout, fractional edges included", async () => {
    const w = 7;
    const h = 5;
    const px = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) px.set([10, 20, 30, 255], i * 4);
    const rects = [
      { x: 0.2, y: 0.3, w: 0.45, h: 0.4 },
      { x: 0.9, y: -0.1, w: 0.5, h: 0.5 },
    ];
    const hidden = hiddenPixels(rects, { width: w, height: h })!;
    let shown = 0;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (!hidden(x, y)) shown++;
    const analyzer = createColorsAnalyzer(
      { width: w, height: h, data: px },
      undefined,
      undefined,
      rects,
    );
    expect((await analyzer.analysis).counted).toBe(shown);
  });

  it("leaves the caller's pixels untouched", async () => {
    const before = data.slice();
    const analyzer = createColorsAnalyzer({ width, height, data }, undefined, undefined, right);
    await analyzer.analysis;
    expect(data).toEqual(before);
  });
});

describe("sameRects", () => {
  it("compares by value, and treats absent as empty", () => {
    const a = [{ x: 0, y: 0, w: 0.5, h: 1 }];
    expect(sameRects(a, [{ x: 0, y: 0, w: 0.5, h: 1 }])).toBe(true);
    expect(sameRects(a, [{ x: 0, y: 0, w: 0.5, h: 0.9 }])).toBe(false);
    expect(sameRects(a, [])).toBe(false);
    expect(sameRects(undefined, [])).toBe(true);
  });
});
