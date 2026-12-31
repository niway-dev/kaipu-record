import { afterEach, describe, expect, it, vi } from "vitest";
import { REDACTION_SOLID_RGB, bakeCanvasRedactions } from "../annotations/redaction";
import type { Annotation } from "../annotations/scene";

/**
 * PII guard for the export path (owner failure: a secret surviving in exported pixels).
 * Every other export test stubs the compositor or the baker, so none of them proves that the
 * bytes that leave the pipeline no longer hold the original pixels under a redaction.
 *
 * jsdom has no canvas, so a small pixel-faithful one is faked here: the "PNG" is the JSON of
 * its RGBA pixels, drawImage copies them in, getImageData/putImageData read and write the real
 * buffer, and toBlob serializes it back. The REAL `bakeCanvasRedactions` runs on top.
 */
type Shot = { w: number; h: number; px: number[] };
const enc = (v: Shot): ArrayBuffer => new TextEncoder().encode(JSON.stringify(v)).buffer;
const dec = (b: ArrayBuffer): Shot => JSON.parse(new TextDecoder().decode(b));

function fakePixelCanvas(): void {
  vi.stubGlobal("createImageBitmap", async (blob: Blob) => {
    const text = await new Promise<string>((resolve) => {
      const r = new FileReader();
      r.onload = () => resolve(r.result as string);
      r.readAsText(blob);
    });
    const shot = JSON.parse(text) as Shot;
    return { width: shot.w, height: shot.h, px: shot.px, close: () => undefined };
  });
  const real = document.createElement.bind(document);
  vi.spyOn(document, "createElement").mockImplementation(((tag: string) => {
    if (tag !== "canvas") return real(tag);
    let buf = new Uint8ClampedArray(0);
    const canvas = {
      width: 0,
      height: 0,
      getContext: () => ({
        drawImage: (bitmap: { px: number[] }) => {
          buf = Uint8ClampedArray.from(bitmap.px);
        },
        getImageData: (x: number, y: number, w: number, h: number) => {
          const data = new Uint8ClampedArray(w * h * 4);
          for (let j = 0; j < h; j++) {
            const from = ((y + j) * canvas.width + x) * 4;
            data.set(buf.subarray(from, from + w * 4), j * w * 4);
          }
          return { data, width: w, height: h };
        },
        putImageData: (
          img: { data: Uint8ClampedArray; width: number; height: number },
          x: number,
          y: number,
        ) => {
          for (let j = 0; j < img.height; j++) {
            buf.set(
              img.data.subarray(j * img.width * 4, (j + 1) * img.width * 4),
              ((y + j) * canvas.width + x) * 4,
            );
          }
        },
      }),
      toBlob: (cb: (b: unknown) => void) =>
        cb({
          arrayBuffer: async () => enc({ w: canvas.width, h: canvas.height, px: [...buf] }),
        }),
    };
    return canvas;
  }) as typeof document.createElement);
}

const SIDE = 8;
/** Every pixel unique and opaque, so "the secret survived" is a per-pixel equality. */
const secretPixel = (x: number, y: number): number[] => [
  200 + x,
  100 + y * 10,
  (x * 31 + y * 17) % 256,
  255,
];
function secretShot(): Shot {
  const px: number[] = [];
  for (let y = 0; y < SIDE; y++) for (let x = 0; x < SIDE; x++) px.push(...secretPixel(x, y));
  return { w: SIDE, h: SIDE, px };
}
const at = (s: Shot, x: number, y: number): number[] => {
  const o = (y * s.w + x) * 4;
  return s.px.slice(o, o + 4);
};

// Redaction over pixels x 2..5, y 2..5 of the 8x8 shot (fractions are exact in binary).
const box: Annotation = { id: "r", kind: "blur", x: 0.25, y: 0.25, w: 0.5, h: 0.5 };
const inside = (x: number, y: number): boolean => x >= 2 && x < 6 && y >= 2 && y < 6;

describe("exported pixels under a redaction (real bake, no mocked baker)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it.each([
    ["blur", undefined],
    ["solid", "solid" as const],
  ])(
    "%s: no original pixel survives inside the box and the outside is untouched",
    async (_name, style) => {
      fakePixelCanvas();
      const out = await bakeCanvasRedactions(enc(secretShot()), {}, [
        { ...box, ...(style ? { style } : {}) } as Annotation,
      ]);
      const shot = dec(out.base);
      for (let y = 0; y < SIDE; y++) {
        for (let x = 0; x < SIDE; x++) {
          if (inside(x, y)) expect(at(shot, x, y)).not.toEqual(secretPixel(x, y));
          else expect(at(shot, x, y)).toEqual(secretPixel(x, y));
        }
      }
      if (style === "solid") {
        expect(at(shot, 3, 3)).toEqual([...REDACTION_SOLID_RGB, 255]);
      }
    },
  );
});
