import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PickedColor } from "@shared/image-inspect-settings";
import { pickedReadout, useInspect } from "./use-inspect";
import type { PixelBuffer } from "./pixel-buffer";

vi.mock("@renderer/features/analytics", () => ({ reportError: vi.fn() }));
vi.mock("./use-picked-colors", () => ({
  usePickedColors: () => ({
    picked: null,
    recents: [],
    loupe: true,
    pick: vi.fn(),
    setLoupe: vi.fn(),
  }),
}));
// The decode is the only part that needs a real canvas; the rest of the module is pure.
vi.mock("./pixel-buffer", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./pixel-buffer")>()),
  decodeSrgbBuffer: vi.fn(),
  isPointVisible: () => true,
}));

const pick: PickedColor = {
  color: { r: 255, g: 0, b: 82, a: 255 },
  captured: { r: 250, g: 10, b: 90, a: 255 },
};

describe("pickedReadout", () => {
  it("formats the stored sRGB color in each format, so Format re-renders the box (AC4)", () => {
    expect(pickedReadout(pick, "hex", false)).toBe("#ff0052");
    expect(pickedReadout(pick, "rgb", false)).toBe("rgb(255, 0, 82)");
    expect(pickedReadout(pick, "hsl", false)).toMatch(/^hsl\(/);
    expect(pickedReadout(pick, "oklch", false)).toMatch(/^oklch\(/);
  });

  it("formats the captured bytes as hex or rgb when As captured is on", () => {
    expect(pickedReadout(pick, "hex", true)).toBe("#fa0a5a");
    expect(pickedReadout(pick, "rgb", true)).toBe("rgb(250, 10, 90)");
    // hsl and oklch are defined from sRGB: captured bytes fall back to the rgb form.
    expect(pickedReadout(pick, "hsl", true)).toBe("rgb(250, 10, 90)");
    expect(pickedReadout(pick, "oklch", true)).toBe("rgb(250, 10, 90)");
  });

  it("falls back to sRGB when the pick predates the captured probe", () => {
    const early: PickedColor = { color: pick.color };
    expect(pickedReadout(early, "hex", true)).toBe("#ff0052");
  });
});

/**
 * A 4 x 2 asset shown at 40 x 20 client px at the origin: every pixel is 10 x 10 on screen.
 * Row 0 is one color; row 1 has a white first pixel and then the dark run.
 */
function asset(): PixelBuffer {
  const width = 4;
  const height = 2;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const v = y === 1 && x === 0 ? 255 : 0;
      data.set([v, v, v, 255], (y * width + x) * 4);
    }
  }
  return { width, height, data };
}

describe("useInspect", () => {
  let frames: FrameRequestCallback[];
  const runFrames = (): void => {
    const pending = frames;
    frames = [];
    act(() => pending.forEach((cb) => cb(0)));
  };

  beforeEach(async () => {
    frames = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => frames.push(cb));
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
    const { decodeSrgbBuffer } = await import("./pixel-buffer");
    vi.mocked(decodeSrgbBuffer).mockResolvedValue(asset());
  });
  afterEach(() => vi.restoreAllMocks());

  function setup(extra: Partial<Parameters<typeof useInspect>[0]> = {}) {
    const img = document.createElement("img");
    img.getBoundingClientRect = () =>
      ({ left: 0, top: 0, width: 40, height: 20, right: 40, bottom: 20, x: 0, y: 0 }) as DOMRect;
    const onPin = vi.fn();
    const image = { displayUrl: "a", getBytes: async () => new ArrayBuffer(0) };
    const hook = renderHook(
      (props: Partial<Parameters<typeof useInspect>[0]>) =>
        useInspect({
          enabled: true,
          image: image as never,
          imgRef: { current: img },
          onPin,
          ...extra,
          ...props,
        }),
      { initialProps: {} },
    );
    return { ...hook, onPin };
  }

  async function activate(h: ReturnType<typeof setup>): Promise<void> {
    await act(async () => {
      h.result.current.setActive(true);
    });
    expect(h.result.current.status).toBe("ready");
    // The decode asks for a first read of the pointer: let it run, so no frame is left pending.
    runFrames();
  }
  const move = (h: ReturnType<typeof setup>, clientX: number, clientY: number): void => {
    act(() => h.result.current.onPointerMove({ clientX, clientY }));
    runFrames();
  };

  it("occludes base pixel readout under overlapping added images and unlocked redactions", async () => {
    // The left half of the asset has an added image over it.
    const h = setup({ occludedNormRects: [{ x: 0, y: 0, w: 0.5, h: 1 }] });
    await activate(h);
    move(h, 5, 5);
    expect(h.result.current.hover).toBeNull();
    expect(h.result.current.loupe).toBeNull();
    expect(h.result.current.empty).toEqual({ clientX: 5, clientY: 5 });
    move(h, 35, 5);
    expect(h.result.current.hover).toMatchObject({ x: 3, y: 0 });
    expect(h.result.current.empty).toBeNull();
  });

  it("re-reads a resting pointer when an added image lands on it", async () => {
    const h = setup();
    await activate(h);
    move(h, 5, 5);
    expect(h.result.current.hover).toMatchObject({ x: 0, y: 0 });
    h.rerender({ occludedNormRects: [{ x: 0, y: 0, w: 0.5, h: 1 }] });
    runFrames();
    expect(h.result.current.hover).toBeNull();
    expect(h.result.current.empty).toEqual({ clientX: 5, clientY: 5 });
  });

  it("pin resamples synchronously at click coordinates before pinning run", async () => {
    const h = setup();
    await activate(h);
    act(() => h.result.current.setRuler("x"));
    move(h, 15, 5);
    expect(h.result.current.run?.run).toMatchObject({ at: 0, from: 0, to: 4 });
    // A fast move to the second row, then a click within the same animation frame.
    act(() => h.result.current.onPointerMove({ clientX: 25, clientY: 15 }));
    let pinned = false;
    act(() => {
      pinned = h.result.current.pin({ clientX: 25, clientY: 15 });
    });
    expect(pinned).toBe(true);
    expect(h.onPin).toHaveBeenCalledWith(
      expect.objectContaining({ axis: "x", at: 1, from: 1, to: 4 }),
    );
  });

  it("does not pin a run under an occluding image", async () => {
    const h = setup({ occludedNormRects: [{ x: 0, y: 0.5, w: 1, h: 0.5 }] });
    await activate(h);
    act(() => h.result.current.setRuler("x"));
    move(h, 15, 5);
    let pinned = true;
    act(() => {
      pinned = h.result.current.pin({ clientX: 25, clientY: 15 });
    });
    expect(pinned).toBe(false);
    expect(h.onPin).not.toHaveBeenCalled();
  });

  it("turns Inspect off when the flag turns off, and refuses to turn it on", async () => {
    const h = setup();
    await activate(h);
    expect(h.result.current.active).toBe(true);
    h.rerender({ enabled: false });
    expect(h.result.current.active).toBe(false);
    act(() => h.result.current.setActive(true));
    expect(h.result.current.active).toBe(false);
  });
});
