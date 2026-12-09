import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildCameraPath, motionBlurSamples } from "../zoom/camera-path";
import { motionRamps, type ZoomSegment } from "../zoom/zoom-model";
import type { Redaction } from "../privacy/redaction";
import { cropRectPx } from "./compose-frame";
import { createOutputComposer, type OutputComposerOptions } from "./compose-output-frame";

interface Call {
  canvas: string;
  call: string;
  args: unknown[];
  alpha: unknown;
}
let log: Call[] = [];
let states = new Map<string, Record<string, unknown>>();

function fakeContext(canvas: string): OffscreenCanvasRenderingContext2D {
  const state: Record<string, unknown> = { imageSmoothingEnabled: true, globalAlpha: 1 };
  const saved: Array<Record<string, unknown>> = [];
  states.set(canvas, state);
  return new Proxy({} as OffscreenCanvasRenderingContext2D, {
    get: (_t, key: string) => {
      if (key === "save") return () => void saved.push({ ...state });
      if (key === "restore") return () => void Object.assign(state, saved.pop());
      return key in state
        ? state[key]
        : (...args: unknown[]) =>
            void log.push({ canvas, call: key, args, alpha: state.globalAlpha });
    },
    set: (_t, key: string, value) => {
      state[key] = value;
      return true;
    },
  });
}

let canvases = 0;
class FakeOffscreenCanvas {
  readonly name: string;
  private readonly context: OffscreenCanvasRenderingContext2D;
  constructor(
    public width: number,
    public height: number,
  ) {
    this.name = `offscreen-${canvases++}`;
    this.context = fakeContext(this.name);
  }
  getContext(): OffscreenCanvasRenderingContext2D {
    return this.context;
  }
}

beforeEach(() => {
  log = [];
  states = new Map();
  canvases = 0;
  vi.stubGlobal("OffscreenCanvas", FakeOffscreenCanvas);
});
afterEach(() => vi.unstubAllGlobals());

const W = 1920;
const H = 1080;
const OUT_FPS = 60;
const FRAME = { tag: "screen-frame" } as unknown as CanvasImageSource;

const zoom: ZoomSegment = {
  id: "z",
  start: 1,
  end: 6,
  scale: 3,
  mode: "fixed",
  anchor: { x: 0.8, y: 0.5 },
  smoothing: 70,
  origin: "auto",
  trigger: "click",
};
const cameraPath = buildCameraPath([zoom], null, 8);
const midRamp = zoom.start + motionRamps(zoom).rampIn / 2;
const plateau = 3.5;

const cover: Redaction = {
  id: "r",
  kind: "cover",
  start: 0,
  end: 10,
  rect: { x: 0.1, y: 0.1, w: 0.2, h: 0.2 },
  fill: "#18181b",
  label: "",
} as Redaction;

function compose(cameraTs: number, options: Partial<OutputComposerOptions> = {}) {
  const composer = createOutputComposer({
    ctx: fakeContext("output"),
    width: W,
    height: H,
    camera: cameraPath,
    redactions: [],
    overlayWindows: [],
    overlayBitmaps: new Map(),
    motionBlur: { fps: OUT_FPS },
    ...options,
  });
  log = [];
  composer.clip(FRAME, cameraTs, 1 / 30, cameraTs, null, cameraTs);
}

const cropDraws = () =>
  log.filter((c) => c.canvas === "output" && c.call === "drawImage" && c.args.length === 9);

describe("createOutputComposer: velocity motion blur", () => {
  it("draws one opaque crop at rest", () => {
    compose(plateau);
    expect(cropDraws()).toHaveLength(1);
    expect(cropDraws()[0].alpha).toBe(1);
  });

  it("draws one crop per sampled camera state, weighted 1, 1/2, ... 1/N, mid-ramp", () => {
    compose(midRamp);
    const samples = motionBlurSamples(cameraPath, midRamp, W, H, OUT_FPS);
    const draws = cropDraws();
    expect(samples.length).toBeGreaterThan(1);
    expect(draws).toHaveLength(samples.length);
    draws.forEach((draw, k) => {
      expect(draw.alpha).toBeCloseTo(1 / (k + 1), 10);
      const { sx, sy, sw, sh } = cropRectPx(samples[k], W, H);
      expect(draw.args.slice(1)).toEqual([sx, sy, sw, sh, 0, 0, W, H]);
    });
  });

  it("restores an opaque canvas after the taps", () => {
    compose(midRamp);
    expect(states.get("output")!.globalAlpha).toBe(1);
  });

  it("draws one crop mid-ramp when motion blur is off", () => {
    compose(midRamp, { motionBlur: null });
    expect(cropDraws()).toHaveLength(1);
    expect(cropDraws()[0].alpha).toBe(1);
  });

  it("draws one crop mid-ramp when the option is absent", () => {
    compose(midRamp, { motionBlur: undefined });
    expect(cropDraws()).toHaveLength(1);
  });

  it("blurs only the redacted work canvas, never the decoded frame", () => {
    compose(midRamp, { redactions: [cover] });
    const work = log.find((c) => c.call === "drawImage" && c.args[0] === FRAME)!.canvas;
    expect(work).not.toBe("output");
    expect(log.filter((c) => c.call === "drawImage" && c.args[0] === FRAME)).toHaveLength(1);
    expect(log.some((c) => c.canvas === work && c.call === "fillRect")).toBe(true);
    expect(cropDraws().length).toBeGreaterThan(1);
    for (const draw of cropDraws()) expect(draw.args[0]).toBeInstanceOf(FakeOffscreenCanvas);
  });
});

describe("motion blur wiring", () => {
  const read = (file: string): string => readFileSync(path.join(__dirname, file), "utf8");

  it("the MP4 worker shutters at its animation fill rate when the plan has it on", () => {
    expect(read("export-worker.ts")).toMatch(
      /motionBlur:\s*plan\.motionBlur\s*\?\s*\{\s*fps:\s*fillFps\s*\}\s*:\s*null/,
    );
  });
});
