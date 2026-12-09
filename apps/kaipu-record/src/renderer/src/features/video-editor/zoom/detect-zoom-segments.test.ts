import { describe, expect, it } from "vitest";
import type { CursorTrack } from "@shared/cursor-track";
import { DEFAULT_QUALITY, RESOLUTION_DIMENSIONS, fitToCap } from "@shared/recording-quality";
import {
  DETECTION,
  activityMarks,
  clusterClicks,
  detectZoomSegments,
  findDwells,
  minClusterScore,
  minDwellMs,
  replaceAutoSegments,
  sharpAutoScale,
} from "./detect-zoom-segments";
import { ZOOM_DEFAULTS, ZOOM_LIMITS, isSoftZoom, type ZoomSegment } from "./zoom-model";

const DISPLAY = { id: "1", width: 1600, height: 1000, scaleFactor: 2 };

function track(partial: Partial<CursorTrack> = {}): CursorTrack {
  return {
    version: 1,
    display: DISPLAY,
    anchor: "exact",
    clicksAvailable: true,
    t: [],
    x: [],
    y: [],
    clicks: [],
    ...partial,
  };
}

/** Pointer idle at (x, y) during [from, to] ms, as CursorSampleBuffer would store it. */
function idle(from: number, to: number, x: number, y: number) {
  return { t: [from, to], x: [x, x], y: [y, y] };
}

function concat(...parts: { t: number[]; x: number[]; y: number[] }[]) {
  return {
    t: parts.flatMap((p) => p.t),
    x: parts.flatMap((p) => p.x),
    y: parts.flatMap((p) => p.y),
  };
}

function click(t: number, x: number, y: number) {
  return { t, x, y, button: 0 as const };
}

function seg(partial: Partial<ZoomSegment>): ZoomSegment {
  return {
    id: "s",
    start: 0,
    end: 1,
    scale: 2,
    mode: "follow",
    anchor: null,
    smoothing: 70,
    origin: "auto",
    trigger: "click",
    ...partial,
  };
}

describe("thresholds", () => {
  it("minClusterScore steps down with sensitivity", () => {
    expect(minClusterScore(1)).toBe(3);
    expect(minClusterScore(29)).toBe(3);
    expect(minClusterScore(30)).toBe(2);
    expect(minClusterScore(49)).toBe(2);
    expect(minClusterScore(50)).toBe(1);
  });
  it("minDwellMs is off below the floor and shrinks towards the minimum", () => {
    const floor = DETECTION.dwellSensitivityFloor;
    expect(minDwellMs(floor - 1)).toBeNull();
    expect(minDwellMs(floor)).toBe(DETECTION.dwellMinMsAtFloor);
    expect(minDwellMs(100)).toBe(DETECTION.dwellMinMsAtMax);
    expect(minDwellMs(ZOOM_DEFAULTS.sensitivity)).toBeNull();
    const mid = minDwellMs((floor + 100) / 2);
    expect(mid).toBe(Math.round((DETECTION.dwellMinMsAtFloor + DETECTION.dwellMinMsAtMax) / 2));
  });
  it("clamps a sensitivity outside 0–100", () => {
    expect(minClusterScore(-40)).toBe(3);
    expect(minClusterScore(1000)).toBe(1);
    expect(minDwellMs(-40)).toBeNull();
    expect(minDwellMs(1000)).toBe(DETECTION.dwellMinMsAtMax);
  });
});

describe("findDwells", () => {
  it("measures an idle stretch from first sample to last duplicate", () => {
    const tr = track(
      concat(idle(0, 100, 0.1, 0.1), idle(200, 3200, 0.5, 0.5), idle(3300, 3300, 0.9, 0.9)),
    );
    expect(findDwells(tr, 0.015, 1000, 3300)).toEqual([{ start: 200, end: 3200, x: 0.5, y: 0.5 }]);
  });
  it("extends a dwell that reaches the end of the track to the duration", () => {
    const tr = track(idle(1000, 1000, 0.5, 0.5));
    expect(findDwells(tr, 0.015, 1000, 5000)).toEqual([{ start: 1000, end: 5000, x: 0.5, y: 0.5 }]);
  });
  it("ignores samples off the captured display", () => {
    const tr = track(idle(0, 5000, 1.5, 0.5));
    expect(findDwells(tr, 0.015, 1000, 5000)).toEqual([]);
  });
});

describe("clusterClicks", () => {
  it("groups clicks close in time and space; splits far ones", () => {
    const tr = track({
      clicks: [
        { t: 1000, x: 0.5, y: 0.5, button: 0 },
        { t: 1800, x: 0.52, y: 0.5, button: 0 },
        { t: 2500, x: 0.9, y: 0.9, button: 0 }, // far in space
        { t: 9000, x: 0.9, y: 0.9, button: 0 }, // far in time
      ],
    });
    expect(clusterClicks(tr).map((c) => c.count)).toEqual([2, 1, 1]);
  });
});

describe("detectZoomSegments", () => {
  const clicks = track({
    ...idle(0, 20_000, 0.5, 0.5),
    clicks: [
      { t: 5000, x: 0.3, y: 0.3, button: 0 },
      { t: 12_000, x: 0.7, y: 0.7, button: 0 },
      { t: 12_500, x: 0.7, y: 0.7, button: 0 },
    ],
  });

  it("proposes one segment per qualifying cluster with lead and hold", () => {
    const lead = DETECTION.clickLeadMs / 1000;
    const hold = DETECTION.clickHoldMs / 1000;
    const segs = detectZoomSegments(clicks, 20, ZOOM_DEFAULTS.sensitivity);
    expect(segs.map((s) => [s.start, s.end])).toEqual([
      [5 - lead, 5 + hold],
      [12 - lead, 12.5 + hold],
    ]);
    expect(segs[0]).toMatchObject({ origin: "auto", trigger: "click" });
  });
  it("keeps only strong clusters at low sensitivity", () => {
    expect(detectZoomSegments(clicks, 20, 30).map((s) => s.start)).toEqual([
      12 - DETECTION.clickLeadMs / 1000,
    ]);
    expect(detectZoomSegments(clicks, 20, 10)).toEqual([]);
  });
  it("clamps a sensitivity above 100 to 100", () => {
    expect(detectZoomSegments(clicks, 20, 1000)).toEqual(detectZoomSegments(clicks, 20, 100));
  });
  it("adds dwell segments only from the dwell sensitivity floor, ignoring edges", () => {
    const tr = track({
      clicksAvailable: false,
      ...concat(idle(0, 500, 0.1, 0.1), idle(3000, 6000, 0.5, 0.5), idle(6100, 20_000, 0.9, 0.9)),
    });
    const floor = DETECTION.dwellSensitivityFloor;
    expect(detectZoomSegments(tr, 20, ZOOM_DEFAULTS.sensitivity)).toEqual([]);
    expect(detectZoomSegments(tr, 20, floor - 1)).toEqual([]);
    const segs = detectZoomSegments(tr, 20, floor);
    expect(segs.map((s) => [s.start, s.end, s.trigger, s.scale])).toEqual([
      [
        3 - DETECTION.dwellLeadMs / 1000,
        6 + DETECTION.dwellHoldMs / 1000,
        "dwell",
        DETECTION.dwellScale,
      ],
    ]);
  });
  it("keeps a dwell zoom sharp on a 1080p recording", () => {
    const tr = track({
      clicksAvailable: false,
      ...concat(idle(0, 500, 0.1, 0.1), idle(3000, 6000, 0.5, 0.5), idle(6100, 20_000, 0.9, 0.9)),
    });
    const [seg] = detectZoomSegments(tr, 20, DETECTION.dwellSensitivityFloor, 1080);
    expect(seg.trigger).toBe("dwell");
    expect(seg.scale).toBeLessThanOrEqual(1.5);
  });
  it("is deterministic (same ids for the same input)", () => {
    expect(detectZoomSegments(clicks, 20, 55)).toEqual(detectZoomSegments(clicks, 20, 55));
    expect(detectZoomSegments(clicks, 20, 55)[0].id).toBe(`auto-${5000 - DETECTION.clickLeadMs}`);
  });
  it("proposes nothing at sensitivity 0", () => {
    expect(detectZoomSegments(clicks, 20, 0)).toEqual([]);
    expect(detectZoomSegments(clicks, 20, -50)).toEqual([]);
  });
  it("clamps a segment to the end of the recording", () => {
    const tr = track({ clicks: [click(1000, 0.5, 0.5)] });
    const [s] = detectZoomSegments(tr, 2.2, ZOOM_DEFAULTS.sensitivity);
    expect(s.start).toBeCloseTo(1 - DETECTION.clickLeadMs / 1000, 9);
    expect(s.end).toBe(2.2);
  });
});

describe("click clusters", () => {
  it("carry the centroid and the bounding box of their clicks", () => {
    const tr = track({ clicks: [click(1000, 0.4, 0.5), click(1500, 0.5, 0.6)] });
    const [cluster] = clusterClicks(tr);
    expect(cluster).toMatchObject({ count: 2, minX: 0.4, maxX: 0.5, minY: 0.5, maxY: 0.6 });
    expect(cluster.x).toBeCloseTo(0.45, 9);
    expect(cluster.y).toBeCloseTo(0.55, 9);
  });
});

describe("click framing", () => {
  it("aims a single click's segment at the click, locked, ending its ramp as the click lands", () => {
    const tr = track({ clicks: [click(5000, 0.85, 0.15)] });
    const [s, ...rest] = detectZoomSegments(tr, 20, ZOOM_DEFAULTS.sensitivity);
    expect(rest).toEqual([]);
    expect(s).toMatchObject({ mode: "fixed", anchor: { x: 0.85, y: 0.15 } });
    expect(s.start).toBeCloseTo(5 - DETECTION.clickLeadMs / 1000, 9);
    expect(s.end).toBeCloseTo(5 + DETECTION.clickHoldMs / 1000, 9);
  });
  it("covers a wide cluster with a following camera that starts on its centroid", () => {
    const tr = track({ clicks: [click(5000, 0.3, 0.3), click(5500, 0.4, 0.3)] });
    const [s] = detectZoomSegments(tr, 20, ZOOM_DEFAULTS.sensitivity);
    expect(s.mode).toBe("follow");
    expect(s.anchor?.x).toBeCloseTo(0.35, 9);
    expect(s.anchor?.y).toBeCloseTo(0.3, 9);
  });
  it("locks a tight cluster on its centroid", () => {
    const tr = track({ clicks: [click(5000, 0.5, 0.5), click(5500, 0.51, 0.5)] });
    const [s] = detectZoomSegments(tr, 20, ZOOM_DEFAULTS.sensitivity);
    expect(s.mode).toBe("fixed");
    expect(s.anchor?.x).toBeCloseTo(0.505, 9);
  });
});

describe("click edge filtering", () => {
  const at = (t: number) =>
    detectZoomSegments(track({ clicks: [click(t, 0.5, 0.5)] }), 20, ZOOM_DEFAULTS.sensitivity);

  it("ignores a click on the Stop button in the last moments", () => {
    expect(at(20_000 - DETECTION.clickEndIgnoreMs + 1)).toEqual([]);
    expect(at(20_000)).toEqual([]);
  });
  it("keeps a click just before the end window", () => {
    expect(at(20_000 - DETECTION.clickEndIgnoreMs)).toHaveLength(1);
  });
  it("ignores a stray click in the first moments", () => {
    expect(at(DETECTION.clickStartIgnoreMs - 1)).toEqual([]);
    expect(at(DETECTION.clickStartIgnoreMs)).toHaveLength(1);
  });
  it("does not let a Stop click stretch the cluster of the click before it", () => {
    const tr = track({
      clicks: [click(18_000, 0.5, 0.5), click(20_000 - DETECTION.clickEndIgnoreMs + 100, 0.5, 0.5)],
    });
    const [s] = detectZoomSegments(tr, 20, ZOOM_DEFAULTS.sensitivity);
    expect(s.end).toBeCloseTo(18 + DETECTION.clickHoldMs / 1000, 9);
  });
});

describe("drag suppression", () => {
  const sensitivity = ZOOM_DEFAULTS.sensitivity;
  const pointer = (samples: [number, number, number][]) => ({
    t: samples.map(([t]) => t),
    x: samples.map(([, x]) => x),
    y: samples.map(([, , y]) => y),
  });

  it("drops an isolated click whose pointer travels far right after it", () => {
    const tr = track({
      ...pointer([
        [4000, 0.2, 0.5],
        [5000, 0.2, 0.5],
        [5300, 0.6, 0.5],
      ]),
      clicks: [click(5000, 0.2, 0.5)],
    });
    expect(detectZoomSegments(tr, 20, sensitivity)).toEqual([]);
  });
  it("keeps a click the pointer stays near", () => {
    const tr = track({
      ...pointer([
        [4000, 0.2, 0.5],
        [5000, 0.2, 0.5],
        [5300, 0.21, 0.5],
      ]),
      clicks: [click(5000, 0.2, 0.5)],
    });
    expect(detectZoomSegments(tr, 20, sensitivity)).toHaveLength(1);
  });
  it("ignores pointer samples that come before the click", () => {
    const tr = track({
      ...pointer([
        [1000, 0.9, 0.5],
        [3000, 0.9, 0.5],
        [5000, 0.2, 0.5],
        [5300, 0.21, 0.5],
      ]),
      clicks: [click(5000, 0.2, 0.5)],
    });
    expect(detectZoomSegments(tr, 20, sensitivity)).toHaveLength(1);
  });
  it("keeps a click when the pointer only leaves after the drag window", () => {
    const tr = track({
      ...pointer([
        [5000, 0.2, 0.5],
        [5000 + DETECTION.dragWindowMs + 100, 0.6, 0.5],
      ]),
      clicks: [click(5000, 0.2, 0.5)],
    });
    expect(detectZoomSegments(tr, 20, sensitivity)).toHaveLength(1);
  });
  it("keeps a click followed by another click where the pointer lands", () => {
    const tr = track({
      ...pointer([
        [5000, 0.3, 0.5],
        [5300, 0.54, 0.5],
      ]),
      clicks: [click(5000, 0.3, 0.5), click(5300, 0.54, 0.5)],
    });
    const segs = detectZoomSegments(tr, 20, sensitivity);
    expect(segs).toHaveLength(1);
    expect(segs[0].anchor?.x).toBeGreaterThan(0.3);
    expect(segs[0].anchor?.x).toBeLessThan(0.54);
  });
  it("keeps a cluster of several clicks while the pointer travels", () => {
    const tr = track({
      ...pointer([
        [5000, 0.3, 0.5],
        [5300, 0.42, 0.5],
      ]),
      clicks: [click(5000, 0.3, 0.5), click(5300, 0.42, 0.5)],
    });
    expect(detectZoomSegments(tr, 20, sensitivity)).toHaveLength(1);
  });
});

describe("spatial-temporal merging", () => {
  const sensitivity = ZOOM_DEFAULTS.sensitivity;
  const detect = (clicks: ReturnType<typeof click>[]) =>
    detectZoomSegments(track({ clicks }), 30, sensitivity);

  it("fuses nearby interactions that follow each other", () => {
    const segs = detect([click(5000, 0.3, 0.3), click(7000, 0.5, 0.3)]);
    expect(segs).toHaveLength(1);
    expect(segs[0].start).toBeCloseTo(5 - DETECTION.clickLeadMs / 1000, 9);
    expect(segs[0].end).toBeCloseTo(7 + DETECTION.clickHoldMs / 1000, 9);
    expect(segs[0].mode).toBe("follow");
  });
  it("keeps far-apart clicks as separate segments with a gap between them", () => {
    const segs = detect([click(5000, 0.1, 0.1), click(8000, 0.9, 0.9)]);
    expect(segs).toHaveLength(2);
    expect(segs[0].end).toBeLessThan(segs[1].start);
    expect(segs.map((s) => s.anchor)).toEqual([
      { x: 0.1, y: 0.1 },
      { x: 0.9, y: 0.9 },
    ]);
  });
  it("hands over at the next start when far-apart segments would overlap", () => {
    const segs = detect([click(5000, 0.1, 0.1), click(6500, 0.9, 0.9)]);
    expect(segs).toHaveLength(2);
    expect(segs[0].end).toBe(segs[1].start);
  });
  it("lets the later click win when the earlier one cannot keep the minimum length", () => {
    const segs = detect([click(5000, 0.1, 0.1), click(5300, 0.9, 0.9)]);
    expect(segs.map((s) => s.anchor)).toEqual([{ x: 0.9, y: 0.9 }]);
  });
  it("never overlaps segments and never drops one below the minimum length", () => {
    const clicks = [0.1, 0.9, 0.1, 0.9, 0.1, 0.9].map((v, i) => click(5000 + i * 1100, v, v));
    const segs = detect(clicks);
    expect(segs.length).toBeGreaterThan(1);
    for (const [i, seg] of segs.entries()) {
      expect(seg.end - seg.start).toBeGreaterThanOrEqual(ZOOM_LIMITS.minSeconds);
      if (i > 0) expect(segs[i - 1].end).toBeLessThanOrEqual(seg.start);
    }
  });
});

describe("resolution-aware scale", () => {
  const one = (sourceHeight?: number) =>
    detectZoomSegments(
      track({ clicks: [click(5000, 0.5, 0.5)] }),
      20,
      ZOOM_DEFAULTS.sensitivity,
      sourceHeight,
    )[0];

  it("stays sharp on a 1080p recording", () => {
    const scale = one(1080).scale;
    expect(scale).toBeLessThanOrEqual(1.5);
    expect(isSoftZoom(1080, scale)).toBe(false);
  });
  it("uses the maximum auto scale on 1440p and 2160p recordings", () => {
    for (const height of [1440, 2160]) {
      const { scale } = one(height);
      expect(scale).toBe(DETECTION.maxAutoScale);
      expect(isSoftZoom(height, scale)).toBe(false);
    }
  });
  it("falls back to the unknown-source scale when the height is 0", () => {
    expect(one(0).scale).toBe(DETECTION.unknownSourceScale);
  });
  it("reads the height from the display when none is given", () => {
    expect(one().scale).toBe(sharpAutoScale(DISPLAY.height * DISPLAY.scaleFactor));
    const small = detectZoomSegments(
      track({
        display: { ...DISPLAY, scaleFactor: 1, height: 1080 },
        clicks: [click(5000, 0.5, 0.5)],
      }),
      20,
      ZOOM_DEFAULTS.sensitivity,
    )[0];
    expect(small.scale).toBe(sharpAutoScale(1080));
  });
  it("never goes below the minimum auto scale on a small recording", () => {
    expect(one(300).scale).toBe(DETECTION.minAutoScale);
  });
  it("caps the scale so every click of a merged group fits with padding", () => {
    const segs = detectZoomSegments(
      track({
        clicks: [
          click(5000, 0.1, 0.5),
          click(7300, 0.3, 0.5),
          click(9600, 0.48, 0.5),
          click(11_900, 0.54, 0.5),
        ],
      }),
      30,
      ZOOM_DEFAULTS.sensitivity,
      2160,
    );
    expect(segs).toHaveLength(1);
    expect(segs[0].scale).toBeCloseTo(1 / (0.44 + DETECTION.clusterPadding), 9);
    expect(segs[0].scale).toBeLessThan(DETECTION.maxAutoScale);
  });
});

describe("passive pointer pauses", () => {
  const paused = track({
    clicksAvailable: false,
    ...concat(
      idle(0, 500, 0.1, 0.1),
      idle(3000, 7000, 0.5, 0.5),
      idle(10_000, 14_000, 0.7, 0.7),
      idle(20_000, 20_000, 0.2, 0.2),
    ),
  });
  it("proposes nothing at the default sensitivity, even with long pauses", () => {
    expect(detectZoomSegments(paused, 30, ZOOM_DEFAULTS.sensitivity)).toEqual([]);
  });
  it("proposes the pauses from the dwell sensitivity floor", () => {
    expect(detectZoomSegments(paused, 30, DETECTION.dwellSensitivityFloor)).toHaveLength(2);
  });
});

describe("click intent over passive pauses", () => {
  const parked = track({
    ...concat(
      idle(0, 5000, 0.1, 0.1),
      idle(5400, 6700, 0.9, 0.9),
      idle(7000, 7000, 0.1, 0.1),
      idle(7400, 8700, 0.9, 0.9),
      idle(9000, 9000, 0.1, 0.1),
    ),
    clicks: [click(5000, 0.1, 0.1), click(7000, 0.1, 0.1), click(9000, 0.1, 0.1)],
  });

  it("keeps a click cluster when its distant pointer pauses merge into one dwell", () => {
    const segs = detectZoomSegments(parked, 30, 100);
    const clickSeg = segs.find((s) => s.trigger === "click");
    expect(clickSeg?.anchor).toEqual({ x: 0.1, y: 0.1 });
    expect(clickSeg!.start).toBeLessThanOrEqual(5 - DETECTION.clickLeadMs / 1000);
    expect(clickSeg!.end).toBeGreaterThanOrEqual(9 + DETECTION.clickHoldMs / 1000);
  });

  it("keeps the click and the part of a long dwell that outlasts it", () => {
    const longPause = track({
      ...concat(
        idle(0, 5000, 0.1, 0.1),
        idle(5400, 15_000, 0.9, 0.9),
        idle(15_500, 15_500, 0.1, 0.1),
      ),
      clicks: [click(5000, 0.1, 0.1)],
    });
    const segs = detectZoomSegments(longPause, 30, 100);
    const clickSeg = segs.find((s) => s.trigger === "click");
    const dwellSeg = segs.find((s) => s.trigger === "dwell");
    expect(clickSeg?.anchor).toEqual({ x: 0.1, y: 0.1 });
    expect(dwellSeg).toBeDefined();
    expect(dwellSeg!.start).toBeGreaterThanOrEqual(clickSeg!.end);
    expect(dwellSeg!.end).toBeGreaterThan(14);
  });
});

describe("replaceAutoSegments", () => {
  it("drops old autos, keeps manuals, and drops new autos overlapping a manual", () => {
    const current = [
      seg({ id: "a", start: 0, end: 2, origin: "auto" }),
      seg({ id: "m", start: 5, end: 7, origin: "manual" }),
    ];
    const detected = [seg({ id: "n1", start: 1, end: 3 }), seg({ id: "n2", start: 6, end: 8 })];
    expect(replaceAutoSegments(current, detected).map((s) => s.id)).toEqual(["n1", "m"]);
  });
  it("never lets a new auto reuse the id of an edited segment", () => {
    // The user dragged `auto-4600` to 20–22 s; it kept its id when it flipped to manual.
    const current = [seg({ id: "auto-4600", start: 20, end: 22, origin: "manual" })];
    const detected = [seg({ id: "auto-4600", start: 4.6, end: 7 })];
    expect(replaceAutoSegments(current, detected).map((s) => s.id)).toEqual(["auto-4600"]);
    expect(replaceAutoSegments(current, detected)[0].origin).toBe("manual");
  });
});

describe("activityMarks", () => {
  it("returns clicks and dwells in seconds with 0–1 strength", () => {
    const tr = track({
      ...concat(idle(0, 600, 0.2, 0.2), idle(700, 4700, 0.5, 0.5), idle(4800, 4800, 0.9, 0.9)),
      clicks: [{ t: 1500, x: 0.5, y: 0.5, button: 0 }],
    });
    expect(activityMarks(tr, 4.8)).toEqual([
      { kind: "click", t: 1.5 },
      { kind: "dwell", start: 0, end: 0.6, strength: 0 },
      { kind: "dwell", start: 0.7, end: 4.7, strength: 1 },
    ]);
  });
});

describe("the default capture quality", () => {
  it("keeps the default auto-zoom sharp on a Retina capture", () => {
    const capHeight = RESOLUTION_DIMENSIONS[DEFAULT_QUALITY.resolution].height;
    const { height } = fitToCap(3024, 1964, capHeight);
    expect(isSoftZoom(height, DETECTION.maxAutoScale)).toBe(false);
  });
});
