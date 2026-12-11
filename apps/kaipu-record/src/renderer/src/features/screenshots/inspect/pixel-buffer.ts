/**
 * The decoded pixels behind Inspect mode (NIW2-699): pure helpers plus the two DOM decoders.
 * The decoders are the only place that touches a canvas, so tests mock them and the rest of
 * the feature stays DOM-free.
 */
import type { Annotation, BasePlacement, CropRect } from "../annotations/scene";
import { p3ToSrgb, type Rgba } from "./color";

export interface PixelBuffer {
  width: number;
  height: number;
  /** RGBA, sRGB, row-major. */
  data: Uint8ClampedArray;
}

/**
 * The pixels of a decoded asset that show: `[x0, x1) x [y0, y1)`, in whole asset pixels. A
 * cropped base keeps the whole asset in memory, so everything that reads pixels (the readout,
 * the loupe, the ruler, the colors) takes this window and treats the rest as not there.
 */
export interface PixelWindow {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** Far above float error at any image size, far below a pixel. */
const WINDOW_EDGE_EPS = 1e-6;

/**
 * The window of `buf` that the base's `baseCrop` shows (0-1 of the asset): the whole image
 * without a crop. A pixel shows when any part of it is inside the crop: the rendered and exported
 * base draws a partly covered edge pixel too, and `clientToBasePixel` reads it. A crop that is not a real window gives an empty window, so nothing is
 * read from an image whose visible part cannot be told.
 */
export function visiblePixelWindow(
  buf: { width: number; height: number },
  crop?: { x: number; y: number; w: number; h: number },
): PixelWindow {
  if (!crop) return { x0: 0, y0: 0, x1: buf.width, y1: buf.height };
  if (![crop.x, crop.y, crop.w, crop.h].every(Number.isFinite) || crop.w <= 0 || crop.h <= 0) {
    return { x0: 0, y0: 0, x1: 0, y1: 0 };
  }
  // A pixel the crop only partly covers still shows, at either edge, so the window rounds the
  // start down and the end up. An edge that float noise put a hair past a pixel boundary must
  // not take in or skip a pixel.
  const clamp = (v: number, side: number): number => Math.min(side, Math.max(0, v));
  const start = (fraction: number, side: number): number =>
    clamp(Math.floor(fraction * side + WINDOW_EDGE_EPS), side);
  const end = (fraction: number, side: number): number =>
    clamp(Math.ceil(fraction * side - WINDOW_EDGE_EPS), side);
  return {
    x0: start(crop.x, buf.width),
    y0: start(crop.y, buf.height),
    x1: end(crop.x + crop.w, buf.width),
    y1: end(crop.y + crop.h, buf.height),
  };
}

const isRealWindow = (c: CropRect): boolean =>
  [c.x, c.y, c.w, c.h].every(Number.isFinite) && c.w > 0 && c.h > 0;

const EMPTY_CROP: CropRect = { x: 0, y: 0, w: 0, h: 0 };

/**
 * The window of the base asset (0-1 of the asset) that the page's crops leave visible: the base's
 * own crop, narrowed by the canvas export frame or, in the classic editor, by the crop of the
 * padded frame. Inspect reads pixels only inside it, so Colors, the ruler and the loupe never
 * see what the export drops.
 *
 * `undefined` = the whole asset shows. A zero rect = nothing shows (the crops do not overlap, or
 * one of them is not a real window): it is fail-closed, like `visiblePixelWindow`.
 */
export function computeInspectCrop(input: {
  canvasMode: boolean;
  baseCrop?: CropRect;
  basePlacement?: BasePlacement;
  /** Canvas mode: the export frame in world units. Pass `undefined` while it is hidden. */
  exportFrame?: CropRect;
  /** Classic mode: the crop of the padded frame, 0-1 of that frame. */
  classicCrop?: CropRect;
  /** The frame's padding, in the same display px as `imageSize`. */
  paddingPx: number;
  /** The laid-out image in display px; `null` before it is laid out. */
  imageSize: { w: number; h: number } | null;
}): CropRect | undefined {
  const { baseCrop } = input;
  let frame: CropRect | undefined;
  if (input.canvasMode && input.exportFrame) {
    // World units -> 0-1 of the whole asset, through where the asset sits.
    const p = input.basePlacement ?? { x: 0, y: 0, scale: 1 };
    const f = input.exportFrame;
    frame =
      isRealWindow(f) && [p.x, p.y, p.scale].every(Number.isFinite) && p.scale > 0
        ? { x: (f.x - p.x) / p.scale, y: (f.y - p.y) / p.scale, w: f.w / p.scale, h: f.h / p.scale }
        : EMPTY_CROP;
  } else if (!input.canvasMode && input.classicCrop) {
    const c = input.classicCrop;
    const size = input.imageSize;
    if (!isRealWindow(c)) frame = EMPTY_CROP;
    // Without a laid-out image the padding cannot be taken off: read nothing rather than a
    // band shifted by the padding. With no padding the crop is already the image's.
    else if (!size || size.w <= 0 || size.h <= 0) frame = input.paddingPx > 0 ? EMPTY_CROP : c;
    else {
      // The crop windows the frame (padding included): take the padding off to land on the image.
      const frameW = size.w + 2 * input.paddingPx;
      const frameH = size.h + 2 * input.paddingPx;
      frame = {
        x: (c.x * frameW - input.paddingPx) / size.w,
        y: (c.y * frameH - input.paddingPx) / size.h,
        w: (c.w * frameW) / size.w,
        h: (c.h * frameH) / size.h,
      };
    }
  }
  if (baseCrop && !isRealWindow(baseCrop)) return EMPTY_CROP;
  if (!frame) return baseCrop;
  // Intersect with the part of the asset that shows without the frame.
  const base = baseCrop ?? { x: 0, y: 0, w: 1, h: 1 };
  const x1 = Math.max(base.x, frame.x);
  const y1 = Math.max(base.y, frame.y);
  const x2 = Math.min(base.x + base.w, frame.x + frame.w);
  const y2 = Math.min(base.y + base.h, frame.y + frame.h);
  if (!(x2 - x1 > WINDOW_EDGE_EPS) || !(y2 - y1 > WINDOW_EDGE_EPS)) return EMPTY_CROP;
  const out = { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
  const coversAsset =
    out.x <= WINDOW_EDGE_EPS &&
    out.y <= WINDOW_EDGE_EPS &&
    out.x + out.w >= 1 - WINDOW_EDGE_EPS &&
    out.y + out.h >= 1 - WINDOW_EDGE_EPS;
  return coversAsset ? undefined : out;
}

/**
 * The parts of the base asset (0-1 of the asset) that something opaque sits over, so the pixel
 * under the pointer there is not the pixel the user sees: added images, and redactions that were
 * not baked into the asset yet. A locked redaction is already in the pixels, so it reads as
 * what it shows. Drawn marks (arrows, boxes, text) do not hide pixels enough to count.
 */
export function occludedBaseNormRects(
  annotations: readonly Annotation[],
  baseRect: { x: number; y: number; w: number; h: number },
): CropRect[] {
  if (![baseRect.x, baseRect.y, baseRect.w, baseRect.h].every(Number.isFinite)) return [];
  if (baseRect.w <= 0 || baseRect.h <= 0) return [];
  const out: CropRect[] = [];
  for (const a of annotations) {
    if (!(a.kind === "image" || (a.kind === "blur" && !a.locked))) continue;
    const x1 = Math.max(0, (a.x - baseRect.x) / baseRect.w);
    const y1 = Math.max(0, (a.y - baseRect.y) / baseRect.h);
    const x2 = Math.min(1, (a.x + a.w - baseRect.x) / baseRect.w);
    const y2 = Math.min(1, (a.y + a.h - baseRect.y) / baseRect.h);
    if (!(x2 > x1) || !(y2 > y1)) continue;
    out.push({ x: x1, y: y1, w: x2 - x1, h: y2 - y1 });
  }
  return out;
}

/** True for a base pixel that something opaque is drawn over. */
export type PixelHidden = (x: number, y: number) => boolean;

/**
 * The pixels under `rects` (0-1 of the asset). A pixel the rect only partly covers counts as
 * covered: the edge rounds toward hiding, the way `visiblePixelWindow` rounds toward showing.
 */
export function hiddenPixels(
  rects: readonly CropRect[],
  buf: { width: number; height: number },
): PixelHidden | undefined {
  if (rects.length === 0) return undefined;
  return (x, y) =>
    rects.some(
      (r) =>
        x >= Math.floor(r.x * buf.width) &&
        x < Math.ceil((r.x + r.w) * buf.width) &&
        y >= Math.floor(r.y * buf.height) &&
        y < Math.ceil((r.y + r.h) * buf.height),
    );
}

export function sampleAt(
  buf: PixelBuffer,
  x: number,
  y: number,
  /** Pixels outside it read as null; absent = the whole image. */
  win?: PixelWindow,
): Rgba | null {
  if (!Number.isInteger(x) || !Number.isInteger(y)) return null;
  if (x < 0 || y < 0 || x >= buf.width || y >= buf.height) return null;
  if (win && (x < win.x0 || y < win.y0 || x >= win.x1 || y >= win.y1)) return null;
  const i = (y * buf.width + x) * 4;
  return { r: buf.data[i], g: buf.data[i + 1], b: buf.data[i + 2], a: buf.data[i + 3] };
}

/**
 * (2r+1)^2 RGBA pixels around (cx, cy); pixels outside the image, outside `win` (a cropped
 * base's hidden part) or under something opaque (`hidden`), stay fully transparent.
 */
export function loupePixels(
  buf: PixelBuffer,
  cx: number,
  cy: number,
  radius: number,
  win?: PixelWindow,
  hidden?: PixelHidden,
): Uint8ClampedArray {
  const side = radius * 2 + 1;
  const out = new Uint8ClampedArray(side * side * 4);
  for (let row = 0; row < side; row++) {
    for (let col = 0; col < side; col++) {
      const x = cx - radius + col;
      const y = cy - radius + row;
      if (hidden?.(x, y)) continue;
      const px = sampleAt(buf, x, y, win);
      if (!px) continue;
      const o = (row * side + col) * 4;
      out[o] = px.r;
      out[o + 1] = px.g;
      out[o + 2] = px.b;
      out[o + 3] = px.a;
    }
  }
  return out;
}

/**
 * The image pixel under a pointer. `rect` is the displayed image's bounding rect, which
 * already includes zoom and pan, so the same point of the picture maps to the same pixel at
 * any zoom. null when the pointer is outside the rect.
 */
export function clientToImagePixel(
  clientX: number,
  clientY: number,
  rect: { left: number; top: number; width: number; height: number },
  buf: { width: number; height: number },
): { x: number; y: number } | null {
  if (rect.width <= 0 || rect.height <= 0) return null;
  const fx = (clientX - rect.left) / rect.width;
  const fy = (clientY - rect.top) / rect.height;
  if (fx < 0 || fy < 0 || fx >= 1 || fy >= 1) return null;
  return { x: Math.floor(fx * buf.width), y: Math.floor(fy * buf.height) };
}

/** The base's view fields that decide which part of the asset shows and where it sits. */
export interface BaseView {
  baseCrop?: { x: number; y: number; w: number; h: number };
  basePlacement?: { x: number; y: number; scale: number };
}

/**
 * The WHOLE asset's rect in client px. The invisible anchor image is the asset at scale 1 at the
 * origin (the layer's unit rect), so a resized or moved base sits at its placement of that rect.
 */
export function assetClientRect(
  anchor: { left: number; top: number; width: number; height: number },
  view: BaseView,
): { left: number; top: number; width: number; height: number } {
  const p = view.basePlacement;
  if (!p) return anchor;
  return {
    left: anchor.left + p.x * anchor.width,
    top: anchor.top + p.y * anchor.height,
    width: p.scale * anchor.width,
    height: p.scale * anchor.height,
  };
}

/**
 * The source pixel under a pointer on the VISIBLE base: through its placement, and null where
 * the crop hides the pixel (the anchor's rect also covers the cropped-out part).
 */
export function clientToBasePixel(
  clientX: number,
  clientY: number,
  anchor: { left: number; top: number; width: number; height: number },
  buf: { width: number; height: number },
  view: BaseView,
): { x: number; y: number } | null {
  const px = clientToImagePixel(clientX, clientY, assetClientRect(anchor, view), buf);
  if (!px || !view.baseCrop) return px;
  const win = visiblePixelWindow(buf, view.baseCrop);
  return px.x < win.x0 || px.y < win.y0 || px.x >= win.x1 || px.y >= win.y1 ? null : px;
}

/**
 * Whether a point on `el` is actually visible: inside every ancestor that clips its content
 * (`overflow` other than `visible`). The classic editor shows a crop as a window over the
 * whole image, so the image's own rect also covers pixels the window hides.
 */
export function isPointVisible(el: Element, clientX: number, clientY: number): boolean {
  for (let node = el.parentElement; node; node = node.parentElement) {
    const cs = getComputedStyle(node);
    const clips = [cs.overflow, cs.overflowX, cs.overflowY].some((v) => v && v !== "visible");
    if (!clips) continue;
    const r = node.getBoundingClientRect();
    if (clientX < r.left || clientX >= r.right || clientY < r.top || clientY >= r.bottom) {
      return false;
    }
  }
  return true;
}

/** Release a canvas's backing store right away instead of waiting for the GC. */
function releaseCanvas(canvas: HTMLCanvasElement): void {
  canvas.width = 0;
  canvas.height = 0;
}

/**
 * Decode PNG bytes into a standalone sRGB buffer. The M0 spike (ADR 0054) measured that an
 * explicit `srgb` canvas reads sRGB swatches back exactly, and that a `willReadFrequently`
 * canvas returns memory to baseline once released. The buffer costs about 81 MiB at 6K, so
 * the canvas and bitmap are dropped and only the copied array is kept.
 */
export async function decodeSrgbBuffer(bytes: ArrayBuffer): Promise<PixelBuffer> {
  const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
  let canvas: HTMLCanvasElement | null = document.createElement("canvas");
  try {
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext("2d", { colorSpace: "srgb", willReadFrequently: true });
    if (!ctx) throw new Error("No 2D canvas context");
    ctx.drawImage(bitmap, 0, 0);
    const image = ctx.getImageData(0, 0, bitmap.width, bitmap.height, { colorSpace: "srgb" });
    return {
      width: image.width,
      height: image.height,
      data: new Uint8ClampedArray(image.data),
    };
  } finally {
    bitmap.close();
    if (canvas) releaseCanvas(canvas);
    canvas = null;
  }
}

/** A small tile read two ways, for the "as captured" and "out of sRGB" readouts. */
export interface ProbeTile {
  sx: number;
  sy: number;
  sw: number;
  sh: number;
  /**
   * The display-profile values ("as captured"), read through a 2D canvas without colour
   * conversion. RGBA. Exact for opaque pixels; the canvas stores premultiplied alpha, so a fully
   * transparent pixel loses its RGB and partial alpha can round.
   */
  raw: Uint8ClampedArray;
  /** The same tile read as Display P3 bytes. RGBA. */
  p3: Uint8ClampedArray;
}

async function readTile(
  blob: Blob,
  rect: { sx: number; sy: number; sw: number; sh: number },
  options: ImageBitmapOptions,
  colorSpace: PredefinedColorSpace,
): Promise<Uint8ClampedArray> {
  const bitmap = await createImageBitmap(blob, rect.sx, rect.sy, rect.sw, rect.sh, options);
  const canvas = document.createElement("canvas");
  try {
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext("2d", { colorSpace, willReadFrequently: true });
    if (!ctx) throw new Error("No 2D canvas context");
    ctx.drawImage(bitmap, 0, 0);
    const image = ctx.getImageData(0, 0, bitmap.width, bitmap.height, { colorSpace });
    return new Uint8ClampedArray(image.data);
  } finally {
    bitmap.close();
    releaseCanvas(canvas);
  }
}

/**
 * Decode the `tile`-pixel square around (x, y), clamped to `bounds` when given. Once with
 * `colorSpaceConversion: "none"` (the raw bytes in the display's profile) and once with the
 * default conversion into a Display P3 canvas, whose bytes tell whether the colour fits sRGB.
 */
export async function probeCaptured(
  bytes: ArrayBuffer,
  x: number,
  y: number,
  tile = 32,
  bounds?: { width: number; height: number },
): Promise<ProbeTile> {
  const half = Math.floor(tile / 2);
  const sx = bounds
    ? Math.min(Math.max(0, x - half), Math.max(0, bounds.width - tile))
    : Math.max(0, x - half);
  const sy = bounds
    ? Math.min(Math.max(0, y - half), Math.max(0, bounds.height - tile))
    : Math.max(0, y - half);
  const sw = bounds ? Math.min(tile, bounds.width - sx) : tile;
  const sh = bounds ? Math.min(tile, bounds.height - sy) : tile;
  const rect = { sx, sy, sw, sh };
  const blob = new Blob([bytes], { type: "image/png" });
  const raw = await readTile(blob, rect, { colorSpaceConversion: "none" }, "srgb");
  const p3 = await readTile(blob, rect, {}, "display-p3");
  return { ...rect, raw, p3 };
}

/** What a probe knows about the image pixel (x, y); null when it is outside the tile. */
export function readProbe(
  probe: ProbeTile,
  x: number,
  y: number,
): { raw: Rgba; outOfGamut: boolean } | null {
  if (x < probe.sx || y < probe.sy || x >= probe.sx + probe.sw || y >= probe.sy + probe.sh) {
    return null;
  }
  const i = ((y - probe.sy) * probe.sw + (x - probe.sx)) * 4;
  const { raw, p3 } = probe;
  return {
    raw: { r: raw[i], g: raw[i + 1], b: raw[i + 2], a: raw[i + 3] },
    outOfGamut: p3ToSrgb([p3[i], p3[i + 1], p3[i + 2]]).outOfGamut,
  };
}
