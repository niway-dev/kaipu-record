import { describe, expect, it } from "vitest";
import type { Annotation } from "../annotations/scene";
import { frameRadius } from "../beautify/backgrounds";
import {
  DEFAULT_EXPORT_SETTINGS,
  extensionFor,
  flattensTransparency,
  mimeTypeFor,
  exportLosesDetail,
  maximumIsSharper,
  neededExport,
  neededExportScale,
  planExport,
  presetOf,
  sanitizeSettings,
  scaledSize,
  settingsForPreset,
  withChange,
} from "./image-export-settings";

describe("presets", () => {
  it("maps each preset to its settings", () => {
    expect(settingsForPreset("recommended")).toMatchObject({
      format: "png",
      scale: 1,
      maxSide: null,
    });
    expect(settingsForPreset("web")).toEqual({
      format: "webp",
      quality: 0.8,
      scale: 1,
      maxSide: 1920,
    });
    expect(settingsForPreset("small")).toEqual({
      format: "jpeg",
      quality: 0.7,
      scale: 1,
      maxSide: 1280,
    });
  });

  it("maps Maximum quality to a PNG whose scale is decided at export time", () => {
    expect(settingsForPreset("maximum")).toMatchObject({
      format: "png",
      scale: "max",
      maxSide: null,
    });
    expect(presetOf(settingsForPreset("maximum"))).toBe("maximum");
    expect(presetOf(withChange(settingsForPreset("maximum"), { scale: 2 }))).toBe("custom");
    // Picking the original size by hand is the Recommended row.
    expect(presetOf(withChange(settingsForPreset("maximum"), { scale: 1 }))).toBe("recommended");
  });

  it("opens on Recommended, what Save writes", () => {
    expect(DEFAULT_EXPORT_SETTINGS.format).toBe("png");
    expect(DEFAULT_EXPORT_SETTINGS.scale).toBe(1);
    expect(presetOf(DEFAULT_EXPORT_SETTINGS)).toBe("recommended");
  });

  it("names the preset the settings equal, and Custom otherwise", () => {
    expect(presetOf(settingsForPreset("web"))).toBe("web");
    expect(presetOf(settingsForPreset("small"))).toBe("small");
    expect(presetOf({ ...settingsForPreset("web"), quality: 0.5 })).toBe("custom");
  });

  it("does not let a PNG's unused quality turn Recommended into Custom", () => {
    expect(presetOf({ ...settingsForPreset("recommended"), quality: 0.3 })).toBe("recommended");
  });

  it("leaves the preset on any edit, and drops the cap with it", () => {
    const edited = withChange(settingsForPreset("web"), { format: "jpeg" });
    expect(edited.maxSide).toBeNull();
    expect(presetOf(edited)).toBe("custom");
    expect(presetOf(withChange(settingsForPreset("web"), { scale: 2 }))).toBe("custom");
  });

  it("keeps the preset and its cap when the chosen value is already selected", () => {
    const web = settingsForPreset("web");
    expect(withChange(web, { format: "webp" })).toBe(web);
    expect(withChange(web, { scale: 1 })).toBe(web);
    expect(withChange(web, { quality: 0.8 })).toBe(web);
    expect(withChange(web, { format: "webp" }).maxSide).toBe(1920);
    expect(presetOf(withChange(web, { scale: 1 }))).toBe("web");
  });
});

describe("scaledSize", () => {
  it("multiplies by the scale", () => {
    expect(scaledSize(1000, 500, 0.5, null)).toEqual({ width: 500, height: 250 });
    expect(scaledSize(1000, 500, 1, null)).toEqual({ width: 1000, height: 500 });
    expect(scaledSize(1000, 500, 2, null)).toEqual({ width: 2000, height: 1000 });
  });

  it("shrinks the longest side to the cap, keeping the ratio", () => {
    expect(scaledSize(3840, 2160, 1, 1920)).toEqual({ width: 1920, height: 1080 });
    // Portrait: the height is the longest side.
    expect(scaledSize(1080, 3840, 1, 1920)).toEqual({ width: 540, height: 1920 });
  });

  it("never upscales to reach a cap", () => {
    expect(scaledSize(800, 600, 1, 1920)).toEqual({ width: 800, height: 600 });
    expect(scaledSize(800, 600, 0.5, 1920)).toEqual({ width: 400, height: 300 });
  });

  it("applies the cap after the scale", () => {
    expect(scaledSize(1920, 1080, 2, 1920)).toEqual({ width: 1920, height: 1080 });
  });

  it("rounds to whole px and never goes below 1", () => {
    expect(scaledSize(101, 51, 0.5, null)).toEqual({ width: 51, height: 26 });
    expect(scaledSize(1, 1, 0.5, null)).toEqual({ width: 1, height: 1 });
  });
});

describe("planExport", () => {
  it("plans Web on a 4K frame: WebP at 0.8, 1920 px, composited at 1×", () => {
    expect(planExport(3840, 2160, settingsForPreset("web"))).toEqual({
      rasterScale: 1,
      width: 1920,
      height: 1080,
      mimeType: "image/webp",
      extension: "webp",
      quality: 0.8,
      flatten: false,
    });
  });

  it("does not upscale a small frame under the Web cap", () => {
    expect(planExport(800, 600, settingsForPreset("web"))).toMatchObject({
      width: 800,
      height: 600,
    });
  });

  it("composites at 2× for 2×, so annotations stay sharp", () => {
    const plan = planExport(1000, 500, { ...DEFAULT_EXPORT_SETTINGS, scale: 2 });
    expect(plan).toMatchObject({ rasterScale: 2, width: 2000, height: 1000 });
  });

  it("composites at 1× and shrinks for 0.5×", () => {
    const plan = planExport(1000, 500, { ...DEFAULT_EXPORT_SETTINGS, scale: 0.5 });
    expect(plan).toMatchObject({ rasterScale: 1, width: 500, height: 250 });
  });

  it("clamps the output with the compositor's raster limit instead of upscaling a smaller bitmap", () => {
    // 5000 px wide: the compositor cannot raster 2× inside 8192, so 2× is really 1×.
    const plan = planExport(5000, 3000, { ...DEFAULT_EXPORT_SETTINGS, scale: 2 });
    expect(plan.rasterScale).toBe(1);
    expect(plan).toMatchObject({ width: 5000, height: 3000 });
  });

  it("plans Maximum quality at the needed scale, output = frame x needed", () => {
    const plan = planExport(1000, 500, settingsForPreset("maximum"), 3);
    expect(plan).toMatchObject({
      rasterScale: 3,
      width: 3000,
      height: 1500,
      mimeType: "image/png",
      extension: "png",
      flatten: false,
    });
  });

  it("plans Maximum quality as 1x when nothing needs more, or the scale is not given", () => {
    expect(planExport(1000, 500, settingsForPreset("maximum"), 1)).toMatchObject({
      rasterScale: 1,
      width: 1000,
    });
    expect(planExport(1000, 500, settingsForPreset("maximum"))).toMatchObject({ rasterScale: 1 });
  });

  it("still clamps Maximum quality to the raster limit", () => {
    expect(planExport(5000, 3000, settingsForPreset("maximum"), 4)).toMatchObject({
      rasterScale: 1,
      width: 5000,
    });
  });

  it("flattens only JPEG", () => {
    expect(planExport(10, 10, settingsForPreset("small")).flatten).toBe(true);
    expect(planExport(10, 10, settingsForPreset("web")).flatten).toBe(false);
    expect(planExport(10, 10, settingsForPreset("recommended")).flatten).toBe(false);
  });
});

describe("format helpers", () => {
  it("gives each format its extension and mime type", () => {
    expect(extensionFor("png")).toBe("png");
    expect(extensionFor("jpeg")).toBe("jpg");
    expect(extensionFor("webp")).toBe("webp");
    expect(mimeTypeFor("png")).toBe("image/png");
    expect(mimeTypeFor("jpeg")).toBe("image/jpeg");
    expect(mimeTypeFor("webp")).toBe("image/webp");
  });

  it("tells the person about the white only for JPEG with no background", () => {
    expect(flattensTransparency("jpeg", "none")).toBe(true);
    expect(flattensTransparency("jpeg", "dark")).toBe(false);
    expect(flattensTransparency("png", "none")).toBe(false);
    expect(flattensTransparency("webp", "none")).toBe(false);
  });

  it("also tells the person when a rounded frame leaves transparent corners over a background", () => {
    expect(flattensTransparency("jpeg", "dark", 12)).toBe(true);
    expect(flattensTransparency("jpeg", "dark", 0)).toBe(false);
    expect(flattensTransparency("png", "dark", 12)).toBe(false);
  });

  it("is told the frame's effective radius: a background rounds even at slider 0", () => {
    expect(flattensTransparency("jpeg", "dark", frameRadius("dark", 0))).toBe(true);
    expect(flattensTransparency("jpeg", "none", frameRadius("none", 0))).toBe(true);
  });
});

describe("sanitizeSettings", () => {
  it("reads settings stored before the presets changed: PNG 1x is Recommended", () => {
    const old = { format: "png", quality: 0.9, scale: 1, maxSide: null };
    expect(presetOf(sanitizeSettings(old))).toBe("recommended");
    expect(sanitizeSettings(old)).toEqual(settingsForPreset("recommended"));
  });

  it("keeps the Maximum quality scale", () => {
    expect(sanitizeSettings(settingsForPreset("maximum"))).toEqual(settingsForPreset("maximum"));
  });

  it("keeps a valid value as it is", () => {
    const web = settingsForPreset("web");
    expect(sanitizeSettings(web)).toEqual(web);
  });

  it("falls back per field on anything unreadable or out of range", () => {
    expect(sanitizeSettings(null)).toEqual(DEFAULT_EXPORT_SETTINGS);
    expect(sanitizeSettings("webp")).toEqual(DEFAULT_EXPORT_SETTINGS);
    expect(sanitizeSettings({ format: "avif", quality: "high", scale: 3, maxSide: -5 })).toEqual(
      DEFAULT_EXPORT_SETTINGS,
    );
    expect(sanitizeSettings({ format: "jpeg", quality: 7 })).toMatchObject({
      format: "jpeg",
      quality: 1,
    });
    expect(sanitizeSettings({ quality: 0 }).quality).toBe(0.1);
  });
});

describe("neededExportScale", () => {
  const base = { width: 1000, height: 500 };
  const frame = { w: 1000, h: 500 };
  /**
   * An added image placed `placedW` base px wide (100 px tall) that shows `nativeW` asset px of
   * width, with the same ratio on y. With a crop, the asset itself is `nativeW / crop.w` wide.
   */
  const image = (
    placedW: number,
    nativeW: number,
    crop?: { x: number; y: number; w: number; h: number },
  ): Annotation => {
    const ratio = nativeW / placedW;
    return {
      id: "i",
      kind: "image",
      assetId: "a",
      x: 0,
      y: 0,
      w: placedW / base.width,
      h: 100 / base.height,
      pixelWidth: nativeW / (crop?.w ?? 1),
      pixelHeight: (100 * ratio) / (crop?.h ?? 1),
      ...(crop ? { crop } : {}),
    };
  };
  const needed = (
    annotations: Annotation[],
    basePlacement?: { x: number; y: number; scale: number },
    f = frame,
  ) => neededExportScale({ annotations, basePlacement }, base, f);

  it("is 1 with no added images", () => {
    expect(needed([])).toBe(1);
  });

  it("is 1 for an image at its native size", () => {
    expect(needed([image(400, 400)])).toBe(1);
  });

  it("is 2 for an image shrunk to half", () => {
    expect(needed([image(400, 800)])).toBe(2);
  });

  it("counts only the visible part of a cropped asset", () => {
    // The asset is 2000 px wide, 50% of it shows (1000 native px) in 250 base px: ratio 4.
    expect(needed([image(250, 1000, { x: 0, y: 0, w: 0.5, h: 1 })])).toBe(4);
  });

  it("rounds a ratio of 1.3 up to 2", () => {
    expect(needed([image(400, 520)])).toBe(2);
  });

  it("stops at 4", () => {
    expect(needed([image(100, 1000)])).toBe(4);
  });

  it("never raises it for an image enlarged beyond native", () => {
    expect(needed([image(800, 200)])).toBe(1);
  });

  it("uses the largest ratio of several images", () => {
    expect(needed([image(400, 400), image(400, 800), image(400, 1200)])).toBe(3);
  });

  it("is clamped by the compositor's raster limit for a huge frame", () => {
    expect(needed([image(400, 1600)], undefined, { w: 5000, h: 3000 })).toBe(1);
    expect(needed([image(400, 1600)], undefined, { w: 3000, h: 2000 })).toBe(2);
  });

  it("counts a resized base: shrunk to a third needs 3", () => {
    expect(needed([], { x: 0, y: 0, scale: 1 / 3 })).toBe(3);
  });

  it("ignores a base enlarged beyond native", () => {
    expect(needed([], { x: 0, y: 0, scale: 2 })).toBe(1);
  });
});

describe("neededExport limited", () => {
  const base = { width: 1000, height: 500 };
  const img = (placedW: number, nativeW: number): Annotation => ({
    id: "i",
    kind: "image",
    assetId: "a",
    x: 0,
    y: 0,
    w: placedW / base.width,
    h: 100 / base.height,
    pixelWidth: nativeW,
    pixelHeight: (100 * nativeW) / placedW,
  });
  const run = (a: Annotation[], f = { w: 1000, h: 500 }) =>
    neededExport({ annotations: a }, base, f);

  it("is not limited for a normal 2x", () => {
    expect(run([img(400, 800)])).toEqual({ scale: 2, limited: false });
  });

  it("is limited when the ratio is above the 4x ceiling", () => {
    expect(run([img(100, 1000)])).toEqual({ scale: 4, limited: true });
  });

  it("is limited when a huge frame clamps the raster", () => {
    expect(run([img(400, 1600)], { w: 5000, h: 3000 })).toEqual({ scale: 1, limited: true });
  });
});

describe("exportLosesDetail", () => {
  const rec = settingsForPreset("recommended");
  it("is true when the planned scale is below the needed one", () => {
    expect(exportLosesDetail(1000, 500, rec, 2)).toBe(true);
  });
  it("is false for Maximum, and for Maximum edited to WebP", () => {
    const max = settingsForPreset("maximum");
    expect(exportLosesDetail(1000, 500, max, 2)).toBe(false);
    expect(exportLosesDetail(1000, 500, withChange(max, { format: "webp" }), 2)).toBe(false);
  });
  it("is false for a custom 2x when 2 is needed", () => {
    expect(exportLosesDetail(1000, 500, withChange(rec, { scale: 2 }), 2)).toBe(false);
  });
  it("is true when the maxSide cap shrinks the output below the need", () => {
    expect(exportLosesDetail(4000, 2000, settingsForPreset("web"), 2)).toBe(true);
  });
  it("is false whenever the needed scale is 1, even when a preset shrinks the output", () => {
    expect(exportLosesDetail(4000, 2000, settingsForPreset("web"), 1)).toBe(false);
    expect(exportLosesDetail(4000, 2000, settingsForPreset("small"), 1)).toBe(false);
    expect(exportLosesDetail(1000, 500, withChange(rec, { scale: 0.5 }), 1)).toBe(false);
  });
  it("is true for Light when 2 is needed", () => {
    expect(exportLosesDetail(1000, 500, settingsForPreset("small"), 2)).toBe(true);
  });
  it("is false when nothing is needed", () => {
    expect(exportLosesDetail(1000, 500, rec, 1)).toBe(false);
  });
});

describe("maximumIsSharper", () => {
  it("is true for Light when 2 is needed", () => {
    expect(maximumIsSharper(1000, 500, settingsForPreset("small"), 2)).toBe(true);
  });
  it("is false when needed is 1 (Maximum is the same 1x)", () => {
    expect(maximumIsSharper(1000, 500, settingsForPreset("recommended"), 1)).toBe(false);
  });
  it("is false for settings already at the max scale", () => {
    const edited = withChange(settingsForPreset("maximum"), { format: "webp" });
    expect(maximumIsSharper(1000, 500, edited, 3)).toBe(false);
  });
});
