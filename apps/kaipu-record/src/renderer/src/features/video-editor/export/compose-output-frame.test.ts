import {
  DEFAULT_CURSOR,
  prepareCursor,
  drawCursor,
  type CursorLayerData,
} from "../cursor/cursor-model";
import { track } from "../cursor/cursor-test-fixtures";
import { readFileSync } from "node:fs";
import path from "node:path";
import { dirnameOf } from "../../../test/source-tree";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WEBCAM_DEFAULTS, type WebcamScene } from "../webcam/webcam-model";
import type { Redaction } from "../privacy/redaction";
import type { CameraPathMessage } from "./export-messages";
import { createOutputComposer } from "./compose-output-frame";

/** Every draw call on every fake canvas, in order, tagged with the canvas it hit. */
let log: Array<{ canvas: string; call: string; args: unknown[] }> = [];

function fakeContext(canvas: string): OffscreenCanvasRenderingContext2D {
  const state: Record<string, unknown> = { imageSmoothingEnabled: true };
  return new Proxy({} as OffscreenCanvasRenderingContext2D, {
    get: (_t, key: string) =>
      key in state
        ? state[key]
        : (...args: unknown[]) => void log.push({ canvas, call: key, args }),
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
  canvases = 0;
  vi.stubGlobal("OffscreenCanvas", FakeOffscreenCanvas);
});
afterEach(() => vi.unstubAllGlobals());

const FRAME = { tag: "screen-frame" } as unknown as CanvasImageSource;
const WEBCAM_FRAME = { tag: "webcam-frame" } as unknown as CanvasImageSource;
const WEBCAM_IMAGE = { image: WEBCAM_FRAME, width: 1280, height: 720 };
/** The webcam frame on screen at source time `sourceTs` (the time its layout is read at). */
const cam = (sourceTs: number) => ({ image: WEBCAM_IMAGE, sourceTs });
const SOURCE = { width: 1920, height: 1080 };

const webcam = (segments: WebcamScene["segments"] = []): WebcamScene => ({
  layout: { ...WEBCAM_DEFAULTS, shadow: false, mirrored: false, scaleDuringZoom: 0.7 },
  segments,
});

/** A camera path that holds `scale` at the frame centre for 10 s (`from` s on; 1 before). */
function camera(scale: number, from = 0): CameraPathMessage {
  const n = 300;
  return {
    fps: 30,
    cx: new Float32Array(n).fill(0.5),
    cy: new Float32Array(n).fill(0.5),
    scale: new Float32Array(n).map((_, i) => (i / 30 >= from ? scale : 1)),
  };
}

const cover: Redaction = {
  id: "r",
  kind: "cover",
  start: 0,
  end: 10,
  rect: { x: 0.1, y: 0.1, w: 0.2, h: 0.2 },
  fill: "#18181b",
  label: "",
} as Redaction;

function composer(opts: {
  cursor?: CursorLayerData;
  camera?: CameraPathMessage | null;
  redactions?: Redaction[];
  webcam?: WebcamScene | null;
  framed?: { width: number; height: number; mode: "fit" | "fill" };
}) {
  const output = fakeContext("output");
  const view = opts.framed ? new FakeOffscreenCanvas(SOURCE.width, SOURCE.height) : null;
  const ctx = view ? fakeContext("view") : output;
  const compose = createOutputComposer({
    ctx,
    width: SOURCE.width,
    height: SOURCE.height,
    camera: opts.camera ?? null,
    cursor: opts.cursor,
    redactions: opts.redactions ?? [],
    overlayWindows: [],
    overlayBitmaps: new Map(),
    webcam: opts.webcam ?? null,
    framing:
      view && opts.framed
        ? {
            view: view as unknown as OffscreenCanvas,
            ctx: output,
            width: opts.framed.width,
            height: opts.framed.height,
            mode: opts.framed.mode,
            padding: "black",
          }
        : null,
  });
  // Construction probes the canvas filter; only what the frames draw matters below.
  log = [];
  return { compose, view };
}

const draws = () => log.filter((entry) => entry.call === "drawImage");
const webcamDraws = () => draws().filter((entry) => entry.args[0] === WEBCAM_FRAME);

describe("createOutputComposer: the webcam layer (features/webcam)", () => {
  it("draws on a direct frame (no zoom, no region): the frame, then the webcam on top", () => {
    const { compose } = composer({ webcam: webcam() });
    compose.clip(FRAME, 1, 1 / 30, 1, cam(1));
    expect(draws().map((d) => d.args[0])).toEqual([FRAME, WEBCAM_FRAME]);
    expect(webcamDraws()[0]!.canvas).toBe("output");
  });

  it("composes frame → redactions → crop, then the webcam last, at full size on the output", () => {
    const { compose } = composer({ webcam: webcam(), camera: camera(2), redactions: [cover] });
    compose.clip(FRAME, 1, 1 / 30, 1, cam(1));
    const calls = log.map((entry) => `${entry.canvas}:${entry.call}`);
    const redaction = calls.findIndex((c) => c.endsWith(":fillRect") && !c.startsWith("output"));
    const crop = log.findIndex(
      (entry) => entry.canvas === "output" && entry.call === "drawImage" && entry.args.length === 9,
    );
    const face = log.findIndex((entry) => entry.args[0] === WEBCAM_FRAME);
    expect(redaction).toBeGreaterThanOrEqual(0);
    expect(redaction).toBeLessThan(crop);
    expect(crop).toBeLessThan(face);
    expect(face).toBe(log.length - 2); // drawImage, then the clip's restore
    // Shrink during zoom: scale 2 ≥ 1.5 → the full scaleDuringZoom (0.7) of a 0.22 bubble.
    const side = webcamDraws()[0]!.args[7] as number;
    expect(side).toBeCloseTo(0.22 * 1080 * 0.7);
  });

  it.each([
    ["Vertical (Fill)", { width: 1080, height: 1920, mode: "fill" as const }],
    ["Square (Fit)", { width: 1080, height: 1080, mode: "fit" as const }],
  ])("%s: the webcam is drawn after the framer, inside the target canvas", (_name, framed) => {
    const { compose, view } = composer({
      webcam: { ...webcam(), layout: { ...webcam().layout, size: 0.6, position: { x: 1, y: 1 } } },
      framed,
    });
    compose.clip(FRAME, 1, 1 / 30, 1, cam(1));
    const framedDraw = log.findIndex(
      (entry) => entry.canvas === "output" && entry.args[0] === view,
    );
    const face = log.findIndex((entry) => entry.args[0] === WEBCAM_FRAME);
    expect(framedDraw).toBeGreaterThanOrEqual(0);
    expect(framedDraw).toBeLessThan(face);
    const [, , , , , dx, dy, dw, dh] = webcamDraws()[0]!.args as number[];
    expect(webcamDraws()[0]!.canvas).toBe("output");
    expect(dx).toBeGreaterThanOrEqual(0);
    expect(dy).toBeGreaterThanOrEqual(0);
    expect(dx + dw).toBeLessThanOrEqual(framed.width + 1e-6);
    expect(dy + dh).toBeLessThanOrEqual(framed.height + 1e-6);
  });

  it("draws nothing inside a hidden segment, or without a webcam frame at that time", () => {
    const { compose } = composer({
      webcam: webcam([{ id: "h", start: 2, end: 4, mode: "hidden" }]),
    });
    compose.clip(FRAME, 3, 1 / 30, 3, cam(3));
    compose.clip(FRAME, 5, 1 / 30, 5, null);
    expect(webcamDraws()).toEqual([]);
    compose.clip(FRAME, 5, 1 / 30, 5, cam(5));
    expect(webcamDraws()).toHaveLength(1);
  });

  it("reads the layer and the camera scale at the webcam frame's time, not the screen frame's (E1)", () => {
    // The clip starts at 1 s; its first screen frame straddles the start (0.95 s). A hidden
    // range and an un-zoomed camera before 1 s must not decide the layer of a frame shown at 1 s.
    const { compose } = composer({
      webcam: webcam([{ id: "h", start: 0.5, end: 1, mode: "hidden" }]),
      camera: camera(2, 1),
    });
    compose.clip(FRAME, 0.95, 1 / 30, 0, cam(1));
    expect(webcamDraws()).toHaveLength(1);
    expect(webcamDraws()[0]!.args[7] as number).toBeCloseTo(0.22 * 1080 * 0.7);
  });

  it("a webcam fill over a still screen crops at the fill's time; redactions stay the held frame's (E9)", () => {
    // The screen frame was decoded at 0.5 s (no zoom yet) and stays up; the zoom starts at
    // 1 s. A fill at 1.5 s re-composes that frame: the crop follows the camera at 1.5 s,
    // while the redaction is still the one over the held frame's own span.
    const early: Redaction = { ...cover, start: 0, end: 0.6 };
    const { compose } = composer({ webcam: webcam(), camera: camera(2, 1), redactions: [early] });
    compose.clip(FRAME, 0.5, 1 / 30, 1.5, cam(1.5), 1.5);
    const crop = log.find(
      (entry) => entry.canvas === "output" && entry.call === "drawImage" && entry.args.length === 9,
    );
    expect(crop).toBeDefined();
    expect(crop!.args[3]).toBeCloseTo(SOURCE.width / 2); // sw: half the frame at 2×
    expect(log.some((entry) => entry.canvas !== "output" && entry.call === "fillRect")).toBe(true);
  });

  it("without a camera time the crop is the held frame's, as before", () => {
    const { compose } = composer({ webcam: webcam(), camera: camera(2, 1) });
    compose.clip(FRAME, 0.5, 1 / 30, 1.5, cam(1.5));
    expect(draws().map((d) => d.args[0])).toEqual([FRAME, WEBCAM_FRAME]); // direct: no crop
  });

  it("a recording without a webcam composes exactly as before, whatever frame is passed", () => {
    const { compose } = composer({ webcam: null });
    compose.clip(FRAME, 1, 1 / 30, 1, cam(1));
    expect(draws().map((d) => d.args[0])).toEqual([FRAME]);
  });

  it("slides draw no webcam, and frame Fit on fixed-canvas presets", () => {
    const { compose, view } = composer({
      webcam: webcam(),
      framed: { width: 1080, height: 1920, mode: "fill" },
    });
    compose.slide(undefined, 1);
    expect(webcamDraws()).toEqual([]);
    const framedDraw = log.find((entry) => entry.canvas === "output" && entry.args[0] === view)!;
    // Fit on a portrait canvas: the landscape view is letterboxed, not cropped (sx = 0).
    expect(framedDraw.args[1]).toBe(0);
  });
});

// The GIF worker's wiring is run for real in gif-worker.test.ts, and the MP4 clip loop in
// export-clip-frames.test.ts. What is left is the MP4 worker's own glue, which cannot be
// mounted in jsdom without faking the whole muxer (Output, CanvasSource, StreamTarget,
// the encoders): a tripwire over its source that the plan's webcam reaches both the composer
// and the clip loop. A harmless refactor of the call shape can trip it.
describe("the MP4 worker hands the plan's webcam to the composer and the clip loop", () => {
  const dir = dirnameOf(import.meta.url);
  const source = readFileSync(path.join(dir, "export-worker.ts"), "utf8").replace(
    /\/\*[\s\S]*?\*\/|\/\/.*$/gm,
    "",
  );

  it("export-worker.ts", () => {
    expect(source).toMatch(/createOutputComposer\(\{[^}]*webcam: plan\.webcam/);
    expect(source).toMatch(/exportClipFrames\(\{[^}]*layer: plan\.webcam/);
  });
});

describe("cursor preview/export parity", () => {
  it("uses the preview painter for held recompositions after crop, at identical source time and fixed size", () => {
    const settings = {
      ...DEFAULT_CURSOR,
      smoothing: 65,
      clickEffect: "ripple" as const,
      clickBounce: true,
    };
    const { compose } = composer({ camera: camera(2), cursor: { track, settings } });
    compose.clip(FRAME, 0.5, 1 / 30, 0.1, null, 0.6);
    const exportCalls = log.filter((x) => x.canvas === "output");
    const start = exportCalls.findIndex((x) => x.call === "save");
    const painted = exportCalls.slice(start).map(({ call, args }) => ({ call, args }));
    log = [];
    drawCursor(
      fakeContext("preview"),
      prepareCursor(track, settings)(
        0.6,
        { cx: 0.5, cy: 0.5, scale: 2 },
        SOURCE.width,
        SOURCE.height,
      ),
    );
    expect(painted).toEqual(log.map(({ call, args }) => ({ call, args })));
  });
  it("keeps pointer scale relative to the footage in portrait Fit", () => {
    const { compose } = composer({
      cursor: { track, settings: DEFAULT_CURSOR },
      framed: { width: 1080, height: 1920, mode: "fit" },
    });
    compose.clip(FRAME, 0, 1 / 30, 0);
    const scale = log.find((x) => x.canvas === "output" && x.call === "scale")!.args;
    expect(scale[0]).toBeCloseTo(
      (DEFAULT_CURSOR.size * ((1080 * SOURCE.height) / SOURCE.width)) / 1080,
    );
  });
  it("has no cursor on slides, suppresses private held frames, and skips missing data", () => {
    const { compose } = composer({
      cursor: { track, settings: DEFAULT_CURSOR },
      redactions: [{ ...cover, start: 0.6, end: 0.7 }],
    });
    compose.clip(FRAME, 0.59, 1 / 30, 0, null, 1.2);
    expect(log.some((x) => x.call === "translate")).toBe(false);
    log = [];
    compose.slide(undefined, 0.5);
    expect(log.some((x) => x.call === "translate")).toBe(false);
    log = [];
    composer({}).compose.clip(FRAME, 0.5, 1 / 30, 0);
    expect(log.some((x) => x.call === "translate")).toBe(false);
  });
  it("places the pointer after fixed-canvas Fill and keeps its output size independent of framing", () => {
    const { compose } = composer({
      cursor: { track, settings: { ...DEFAULT_CURSOR, smoothing: 0 } },
      framed: { width: 1080, height: 1920, mode: "fill" },
    });
    compose.clip(FRAME, 0, 1 / 30, 0);
    expect(log.find((x) => x.canvas === "output" && x.call === "translate")?.args).toEqual([
      540, 960,
    ]);
    const scale = log.find((x) => x.canvas === "output" && x.call === "scale")!.args;
    expect(scale[0]).toBeCloseTo((DEFAULT_CURSOR.size * 1920) / 1080);
  });
});
