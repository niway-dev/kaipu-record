import { describe, expect, it } from "vitest";
import {
  CURSOR_SIZE_MAX,
  CURSOR_SIZE_MIN,
  DEFAULT_CURSOR,
  type CursorSettings,
  cameraSmoothing,
  cursorLayerData,
  cursorSizeToSlider,
  drawCursor,
  cursorSliderToSize,
  isCursorAnimatingAt,
  parseCursorSettings,
  prepareCursor,
} from "./cursor-model";
import { initialScene } from "../scene";
import { parseSession, serializeSession } from "../session";
import { buildExportPlan, sliceExportPlan } from "../export/export-plan";
import type { Redaction } from "../privacy/redaction";
import { track } from "./cursor-test-fixtures";
import type { CursorTrack } from "@shared/cursor-track";
const identity = { cx: 0.5, cy: 0.5, scale: 1 };
describe("editable cursor", () => {
  it("requires positive exclusion provenance and nonempty recorded positions", () => {
    for (const capture of [null, undefined, {}, { cursorPixels: "embedded" as const }])
      expect(cursorLayerData(capture, track)).toBeNull();
    expect(cursorLayerData({ cursorPixels: "excluded" }, null)).toBeNull();
    expect(
      cursorLayerData({ cursorPixels: "excluded" }, { ...track, t: [], x: [], y: [] }),
    ).toBeNull();
    expect(cursorLayerData({ cursorPixels: "excluded" }, track)?.settings.visible).toBe(true);
  });
  it("transforms the hotspot after camera crop and grows the pointer gently, capped, with magnification", () => {
    const at = prepareCursor(track, DEFAULT_CURSOR);
    const original = at(0.5, identity, 1920, 1080)!;
    const zoomed = at(0.5, { ...identity, scale: 2 }, 1920, 1080)!;
    expect(original.x).toBeCloseTo(1152);
    expect(zoomed.x).toBeCloseTo(1344);
    expect(original.size).toBeCloseTo(DEFAULT_CURSOR.size);
    expect(zoomed.size).toBeGreaterThan(original.size);
    expect(zoomed.size).toBeLessThan(original.size * 1.25);
    const deep = at(0.5, { cx: 0.6, cy: 0.5, scale: 8 }, 1920, 1080)!;
    expect(deep.size).toBeCloseTo(original.size * 1.25);
    expect(at(0.5, { cx: 0.6, cy: 0.5, scale: 40 }, 1920, 1080)!.size).toBeCloseTo(deep.size);
    expect(at(0.5, { ...identity, cx: 0.25, scale: 4 }, 1920, 1080)).toBeNull();
  });
  it("smoothing and effects are repeatable after arbitrary seeks and cuts", () => {
    const settings = {
      ...DEFAULT_CURSOR,
      smoothing: 80,
      clickEffect: "ripple" as const,
      clickBounce: true,
    };
    const at = prepareCursor(track, settings),
      expected = at(0.6, identity, 1920, 1080);
    at(2.5, identity, 1920, 1080);
    at(0, identity, 1920, 1080);
    expect(at(0.6, identity, 1920, 1080)).toEqual(expected);
    expect(prepareCursor(track, settings)(0.6, identity, 1920, 1080)).toEqual(expected);
    expect(expected?.click?.progress).toBeCloseTo(0.2);
    expect(expected?.bounce).toBeLessThan(1);
    const scene = initialScene(3);
    scene.items = [
      { id: "cut", kind: "clip", sourceStart: 0.5, sourceEnd: 1 },
      { id: "slide", kind: "slide", assetId: "a", duration: 1, naturalWidth: 1, naturalHeight: 1 },
      { id: "later", kind: "clip", sourceStart: 2, sourceEnd: 3 },
    ];
    expect(sliceExportPlan(buildExportPlan(scene), 0.1, 2).segments[0]).toMatchObject({
      sourceStart: 0.6,
    });
    expect(at(0.6, identity, 1920, 1080)).toEqual(expected);
  });
  it("never invents clicks without click capture, even with populated click data", () => {
    const result = prepareCursor(
      { ...track, clicksAvailable: false },
      { ...DEFAULT_CURSOR, clickEffect: "circle", clickBounce: true },
    )(0.6, identity, 1920, 1080);
    expect(result?.click).toBeNull();
    expect(result?.bounce).toBe(1);
  });
  it("honours idle, track truncation, off-display, visibility and privacy boundaries", () => {
    const at = prepareCursor(track, { ...DEFAULT_CURSOR, idleHide: true });
    expect(at(2.499, identity, 1920, 1080)).not.toBeNull();
    expect(at(2.5, identity, 1920, 1080)).toBeNull();
    expect(at(-0.001, identity, 1920, 1080)).toBeNull();
    // Native hooks may start milliseconds after the first video packet. Clamp to the
    // first recorded position so opening the initial cursor-free frame has a pointer.
    expect(
      prepareCursor(
        { ...track, t: track.t.map((t) => t + 53) },
        { ...DEFAULT_CURSOR, smoothing: 0 },
      )(0, identity, 1920, 1080),
    ).toMatchObject({ x: 960, y: 540 });
    expect(
      prepareCursor({ ...track, truncatedAtMs: 600 }, DEFAULT_CURSOR)(0.6, identity, 1920, 1080),
    ).toBeNull();
    expect(
      prepareCursor({ ...track, x: [-1, -1, -1, -1, -1] }, DEFAULT_CURSOR)(
        0.5,
        identity,
        1920,
        1080,
      ),
    ).toBeNull();
    expect(
      prepareCursor(track, { ...DEFAULT_CURSOR, visible: false })(0.5, identity, 1920, 1080),
    ).toBeNull();
    expect(at(0.5, identity, 1920, 1080, [{ start: 0.5, end: 1 } as Redaction])).toBeNull();
  });
  it("migrates legacy sessions without losing cuts and normalizes malformed settings", () => {
    const scene = initialScene(3);
    delete scene.cursor;
    const migrated = parseSession(serializeSession(scene))!.scene;
    expect(migrated.cursor).toEqual(DEFAULT_CURSOR);
    expect(migrated.items).toEqual(scene.items);
    expect(
      parseCursorSettings({ size: 1000, smoothing: -3, style: "hand", visible: false }),
    ).toMatchObject({ size: CURSOR_SIZE_MAX, smoothing: 0, style: "arrow", visible: false });
    // A field the saved settings lack takes today's default, not "off".
    expect(parseCursorSettings({ size: 40 })).toEqual({ ...DEFAULT_CURSOR, size: 40 });
    migrated.cursor = {
      ...DEFAULT_CURSOR,
      style: "dot",
      size: 64,
      clickEffect: "ripple",
      idleHide: true,
    };
    expect(parseSession(serializeSession(migrated))!.scene).toEqual(migrated);
  });
  it("smooths without lag: a click lands under the pointer, not behind it", () => {
    // Pointer jumps from x=0.2 to x=0.8 at t=1000 ms and clicks there at t=1100 ms.
    const t = Array.from({ length: 41 }, (_, i) => i * 50);
    const step: CursorTrack = {
      ...track,
      t,
      x: t.map((ms) => (ms < 1000 ? 0.2 : 0.8)),
      y: t.map(() => 0.5),
      clicks: [{ t: 1100, x: 0.8, y: 0.5, button: 0 }],
    };
    const smooth = prepareCursor(step, { ...DEFAULT_CURSOR, smoothing: 50 });
    const atClick = smooth(1.1, identity, 1000, 1000)!;
    const raw = prepareCursor(step, { ...DEFAULT_CURSOR, smoothing: 0 })(
      1.1,
      identity,
      1000,
      1000,
    )!;
    expect(raw.x).toBeCloseTo(800);
    // A causal filter with tau = 100 ms would still be ~37% short (x ≈ 578) 100 ms later.
    expect(atClick.x).toBeGreaterThan(700);
    // And the motion is still smoothed: halfway through the jump the pointer is between.
    const mid = smooth(1.0, identity, 1000, 1000)!.x;
    expect(mid).toBeGreaterThan(300);
    expect(mid).toBeLessThan(700);
  });
  it("draws the click ripple exactly under the arrow tip when the pointer sweeps in and out", () => {
    const t = [
      0, 1000, 1010, 1020, 1030, 1040, 1050, 1060, 1070, 1080, 1090, 1100, 1110, 1120, 3000,
    ];
    const progress = (ms: number): number => Math.min(1, Math.max(0, (ms - 1000) / 120));
    const at = (ms: number) => {
      const p = progress(ms);
      return ms <= 1060
        ? { x: 0.2 + 0.3 * (p / 0.5), y: 0.5 }
        : { x: 0.5, y: 0.5 + 0.3 * ((p - 0.5) / 0.5) };
    };
    const sweep: CursorTrack = {
      ...track,
      t,
      x: t.map((ms) => at(ms).x),
      y: t.map((ms) => at(ms).y),
      clicks: [{ t: 1060, x: 0.5, y: 0.5, button: 0 }],
    };
    const frame = prepareCursor(sweep, { ...DEFAULT_CURSOR, smoothing: 80 })(
      1.06,
      identity,
      1920,
      1080,
    )!;
    expect(frame.click).not.toBeNull();
    expect(Math.hypot(frame.x - frame.click!.x, frame.y - frame.click!.y)).toBeLessThan(0.5);
  });
  it("hides the pointer and the click ripple while a redaction covers the click, and its ripple afterwards", () => {
    const redactions = [{ start: 0.45, end: 0.55 } as Redaction];
    const at = prepareCursor(track, { ...DEFAULT_CURSOR, smoothing: 80, clickEffect: "ripple" });
    expect(at(0.5, identity, 1920, 1080)?.click).not.toBeNull();
    for (const seconds of [0.45, 0.5, 0.55])
      expect(at(seconds, identity, 1920, 1080, redactions)).toBeNull();
    const after = at(0.6, identity, 1920, 1080, redactions);
    expect(after).not.toBeNull();
    expect(after?.click).toBeNull();
    expect(after?.bounce).toBe(1);
  });
  it("smooths the follow camera like the drawn pointer while it is drawn, and gently otherwise", () => {
    const drawn = { track, settings: { ...DEFAULT_CURSOR, smoothing: 83 } };
    expect(cameraSmoothing(drawn)).toBe(83);
    expect(cameraSmoothing({ ...drawn, settings: { ...drawn.settings, visible: false } })).toBe(
      DEFAULT_CURSOR.smoothing,
    );
    expect(cameraSmoothing(null)).toBe(DEFAULT_CURSOR.smoothing);
  });
  describe("click press", () => {
    const pressAt = (ms: number): number =>
      prepareCursor(track, { ...DEFAULT_CURSOR, smoothing: 0 })(
        (500 + ms) / 1000,
        identity,
        1920,
        1080,
      )!.bounce;

    it("dips to 0.84 in 55 ms and is back to 1 by 240 ms", () => {
      expect(pressAt(0)).toBe(1);
      expect(pressAt(55)).toBeCloseTo(0.84, 6);
      expect(pressAt(240)).toBe(1);
      expect(pressAt(400)).toBe(1);
    });

    it("never presses deeper than 0.84 and only goes down until the dip", () => {
      const ages = Array.from({ length: 241 }, (_, i) => i);
      expect(Math.min(...ages.map(pressAt))).toBeGreaterThanOrEqual(0.84 - 1e-9);
      for (let ms = 1; ms <= 55; ms++) expect(pressAt(ms)).toBeLessThanOrEqual(pressAt(ms - 1));
    });

    it("recovers continuously", () => {
      for (let ms = 1; ms <= 240; ms++)
        expect(Math.abs(pressAt(ms) - pressAt(ms - 1))).toBeLessThan(0.02);
    });
  });
  describe("velocity tilt", () => {
    const limit = (12 * Math.PI) / 180;
    const moving = (dx: number, style: CursorSettings["style"] = "arrow") => {
      const t = [0, 1000, 1020, 1040, 1060, 1080, 3000];
      const x = [0.5, 0.5, 0.5 + dx / 4, 0.5 + dx / 2, 0.5 + (3 * dx) / 4, 0.5 + dx, 0.5 + dx];
      const sweep: CursorTrack = { ...track, t, x, y: t.map(() => 0.5), clicks: [] };
      return prepareCursor(sweep, { ...DEFAULT_CURSOR, smoothing: 0, style });
    };

    it("leans toward the direction of travel and is level at rest", () => {
      expect(moving(0.3)(1.04, identity, 1920, 1080)!.tilt).toBeGreaterThan(0);
      expect(moving(-0.3)(1.04, identity, 1920, 1080)!.tilt).toBeLessThan(0);
      expect(moving(0.3)(2.5, identity, 1920, 1080)!.tilt).toBe(0);
    });

    it("never exceeds 12 degrees, however fast the pointer moves", () => {
      for (const dx of [0.4, -0.4])
        expect(Math.abs(moving(dx)(1.04, identity, 1920, 1080)!.tilt)).toBeCloseTo(limit, 9);
    });

    it("is not applied to the dot or the spotlight", () => {
      for (const style of ["dot", "spotlight"] as const)
        expect(moving(0.3, style)(1.04, identity, 1920, 1080)!.tilt).toBe(0);
    });

    it("is a pure function of the instant, whatever was sampled before", () => {
      const at = moving(0.3);
      const first = at(1.04, identity, 1920, 1080)!.tilt;
      at(2.5, identity, 1920, 1080);
      expect(at(1.04, identity, 1920, 1080)!.tilt).toBe(first);
    });
  });
  it("rotates the drawn arrow about its hotspot by the frame tilt", () => {
    const calls: string[] = [];
    const ctx = new Proxy(
      {},
      {
        get:
          (_, name: string) =>
          (...args: unknown[]) => {
            if (name === "translate" || name === "rotate") calls.push(`${name}:${args.join(",")}`);
          },
        set: () => true,
      },
    ) as unknown as CanvasRenderingContext2D;
    drawCursor(ctx, {
      x: 10,
      y: 20,
      size: 40,
      style: "arrow",
      bounce: 1,
      tilt: 0.2,
      click: null,
    });
    expect(calls).toEqual(["translate:10,20", "rotate:0.2"]);
  });
  it("defaults to a 38 px arrow and keeps the size a session saved", () => {
    expect(DEFAULT_CURSOR.size).toBe(38);
    expect(parseCursorSettings({ size: 56 }).size).toBe(56);
    expect(parseCursorSettings({}).size).toBe(38);
  });
  it("maps the size slider on a ratio scale, so each step is a visible change", () => {
    expect(cursorSliderToSize(0)).toBe(CURSOR_SIZE_MIN);
    expect(cursorSliderToSize(100)).toBe(CURSOR_SIZE_MAX);
    expect(cursorSliderToSize(cursorSizeToSlider(DEFAULT_CURSOR.size))).toBe(DEFAULT_CURSOR.size);
    // Equal slider distances give equal size ratios.
    const ratio = (a: number, b: number) => cursorSliderToSize(b) / cursorSliderToSize(a);
    expect(ratio(25, 50)).toBeCloseTo(ratio(50, 75), 1);
  });

  describe("isCursorAnimatingAt", () => {
    const still: CursorTrack = {
      ...track,
      t: [0, 3000],
      x: [0.5, 0.5],
      y: [0.5, 0.5],
      clicks: [{ t: 1000, x: 0.5, y: 0.5, button: 0 }],
    };
    const settings = { ...DEFAULT_CURSOR, smoothing: 0 };

    it("is true while the pointer travels and false once it rests", () => {
      const prepared = prepareCursor(track, settings);
      expect(isCursorAnimatingAt(prepared, 0.25)).toBe(true);
      expect(isCursorAnimatingAt(prepared, 1.5)).toBe(false);
    });

    it("stays true while the pointer creeps slower than a quarter pixel per refresh", () => {
      const creep: CursorTrack = {
        ...track,
        t: [0, 3000],
        x: [0.5, 0.5 + 30 / 2560],
        y: [0.5, 0.5],
        clicks: [],
      };
      const prepared = prepareCursor(creep, settings);
      expect(isCursorAnimatingAt(prepared, 1.5)).toBe(true);
    });

    it("is true while a click ripple is visible, false before and after it", () => {
      const prepared = prepareCursor(still, { ...settings, clickEffect: "ripple" });
      expect(isCursorAnimatingAt(prepared, 0.5)).toBe(false);
      expect(isCursorAnimatingAt(prepared, 1.3)).toBe(true);
      expect(isCursorAnimatingAt(prepared, 1.6)).toBe(false);
    });

    it("follows the bounce alone when the click effect is off", () => {
      const prepared = prepareCursor(still, {
        ...settings,
        clickEffect: "none",
        clickBounce: true,
      });
      expect(isCursorAnimatingAt(prepared, 1.1)).toBe(true);
      expect(isCursorAnimatingAt(prepared, 1.3)).toBe(false);
    });

    describe("while the arrow tilts", () => {
      const t = [0, 1000, 1020, 1040, 1060, 1080, 3000];
      const x = [0.5, 0.5, 0.55, 0.6, 0.65, 0.7, 0.7];
      const sweep: CursorTrack = { ...track, t, x, y: t.map(() => 0.5), clicks: [] };

      it("is true just before the pointer starts and just after it stops", () => {
        const prepared = prepareCursor(sweep, settings);
        expect(isCursorAnimatingAt(prepared, 1.0)).toBe(true);
        expect(isCursorAnimatingAt(prepared, 1.1)).toBe(true);
        expect(isCursorAnimatingAt(prepared, 1.5)).toBe(false);
      });

      it("ignores the tilt of a dot or a spotlight", () => {
        for (const style of ["dot", "spotlight"] as const) {
          const prepared = prepareCursor(sweep, { ...settings, style });
          expect(isCursorAnimatingAt(prepared, 1.0)).toBe(false);
          expect(isCursorAnimatingAt(prepared, 1.1)).toBe(false);
        }
      });

      it("is false when residual drift is too small to tilt visibly", () => {
        const drift = 1e-9;
        const settled: CursorTrack = {
          ...track,
          t,
          x: [
            0.5,
            0.5,
            0.5 + drift / 4,
            0.5 + drift / 2,
            0.5 + (3 * drift) / 4,
            0.5 + drift,
            0.5 + drift,
          ],
          y: t.map(() => 0.5),
          clicks: [],
        };
        const prepared = prepareCursor(settled, settings);
        expect(isCursorAnimatingAt(prepared, 1.0)).toBe(false);
        expect(isCursorAnimatingAt(prepared, 1.1)).toBe(false);
      });
    });

    it("is false when the cursor layer is hidden", () => {
      const prepared = prepareCursor(still, { ...settings, visible: false });
      expect(isCursorAnimatingAt(prepared, 1.1)).toBe(false);
    });
  });
});
