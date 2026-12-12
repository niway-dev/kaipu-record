import { describe, expect, it } from "vitest";
import { initialScene, type SceneSource, type VideoScene } from "./scene";
import { parseSession, serializeSession } from "./session";
import { PADDING_RANGE, RADIUS_RANGE, SHADOW_RANGE } from "../screenshots/beautify/backgrounds";
import { DEFAULT_BACKGROUND } from "./background";
import { SESSION_BEFORE_WEBCAM } from "./session-before-webcam.fixture";
import { easeValue } from "./webcam/easing";
import { webcamSizePreset, webcamStateAt } from "./webcam/webcam-model";
import { ZOOM_DEFAULTS } from "./zoom/zoom-model";

// ── Fixtures ─────────────────────────────────────────────────────────────────

const CLIP_ITEM = {
  id: "clip-1",
  kind: "clip" as const,
  sourceStart: 0,
  sourceEnd: 10,
};

const SLIDE_ITEM = {
  id: "slide-1",
  kind: "slide" as const,
  assetId: "asset-uuid-1",
  duration: 3,
  naturalWidth: 1920,
  naturalHeight: 1080,
};

const BOX_OVERLAY = {
  id: "box-1",
  kind: "box" as const,
  start: 1,
  end: 5,
  color: "#ff0000",
  x: 0.1,
  y: 0.2,
  w: 0.3,
  h: 0.15,
  stroke: 2,
  seed: 42,
};

const ARROW_OVERLAY = {
  id: "arrow-1",
  kind: "arrow" as const,
  start: 2,
  end: 6,
  color: "#00ff00",
  x1: 0.1,
  y1: 0.1,
  x2: 0.9,
  y2: 0.9,
  stroke: 3,
  seed: 99,
};

const TEXT_OVERLAY = {
  id: "text-1",
  kind: "text" as const,
  start: 0,
  end: 8,
  color: "#0000ff",
  x: 0.5,
  y: 0.5,
  text: "Hello world",
  size: 1,
};

const FULL_SCENE: VideoScene = {
  ...initialScene(10),
  items: [CLIP_ITEM, SLIDE_ITEM],
  overlays: [BOX_OVERLAY, ARROW_OVERLAY, TEXT_OVERLAY],
};

// ── Round-trip ────────────────────────────────────────────────────────────────

describe("serializeSession / parseSession — round-trips", () => {
  it("round-trips a full scene with all three overlay kinds and a slide", () => {
    const json = serializeSession(FULL_SCENE);
    const result = parseSession(json);

    expect(result).not.toBeNull();
    expect(result!.version).toBe(1);
    expect(result!.scene.items).toHaveLength(2);
    expect(result!.scene.overlays).toHaveLength(3);

    // Structural equality for each item/overlay type
    const [clip, slide] = result!.scene.items;
    expect(clip).toMatchObject(CLIP_ITEM);
    expect(slide).toMatchObject(SLIDE_ITEM);

    const [box, arrow, text] = result!.scene.overlays;
    expect(box).toMatchObject(BOX_OVERLAY);
    expect(arrow).toMatchObject(ARROW_OVERLAY);
    expect(text).toMatchObject(TEXT_OVERLAY);
  });

  it("round-trips a scene with only clips and no overlays", () => {
    const scene: VideoScene = { ...initialScene(10), items: [CLIP_ITEM], overlays: [] };
    const result = parseSession(serializeSession(scene));
    expect(result).not.toBeNull();
    expect(result!.scene.items).toHaveLength(1);
    expect(result!.scene.overlays).toHaveLength(0);
  });
});

// ── Null paths ────────────────────────────────────────────────────────────────

describe("parseSession — null on invalid input", () => {
  it("returns null for invalid JSON", () => {
    expect(parseSession("not json at all")).toBeNull();
    expect(parseSession("{broken")).toBeNull();
    expect(parseSession("")).toBeNull();
  });

  it("returns null for wrong version", () => {
    const withWrongVersion = JSON.stringify({ version: 3, scene: { items: [], overlays: [] } });
    expect(parseSession(withWrongVersion)).toBeNull();

    const withNoVersion = JSON.stringify({ scene: { items: [], overlays: [] } });
    expect(parseSession(withNoVersion)).toBeNull();
  });

  it("returns null when items array is missing", () => {
    const noItems = JSON.stringify({ version: 1, scene: { overlays: [] } });
    expect(parseSession(noItems)).toBeNull();
  });

  it("returns null when overlays array is missing", () => {
    const noOverlays = JSON.stringify({ version: 1, scene: { items: [] } });
    expect(parseSession(noOverlays)).toBeNull();
  });

  it("returns null for an item with an unknown kind", () => {
    const scene = {
      version: 1,
      scene: {
        items: [{ id: "x", kind: "video", src: "foo" }],
        overlays: [],
      },
    };
    expect(parseSession(JSON.stringify(scene))).toBeNull();
  });

  it("returns null for an overlay with an unknown kind", () => {
    const scene = {
      version: 1,
      scene: {
        items: [],
        overlays: [{ id: "x", kind: "circle", start: 0, end: 1, color: "#fff" }],
      },
    };
    expect(parseSession(JSON.stringify(scene))).toBeNull();
  });

  it("returns null for non-numeric times on a clip item", () => {
    const badClip = {
      version: 1,
      scene: {
        items: [{ id: "c", kind: "clip", sourceStart: "not-a-number", sourceEnd: 10 }],
        overlays: [],
      },
    };
    expect(parseSession(JSON.stringify(badClip))).toBeNull();
  });

  it("returns null for non-numeric times on an overlay", () => {
    const badOverlay = {
      version: 1,
      scene: {
        items: [],
        overlays: [
          {
            id: "o",
            kind: "box",
            start: "two",
            end: 5,
            color: "#f00",
            x: 0,
            y: 0,
            w: 1,
            h: 1,
            stroke: 1,
            seed: 0,
          },
        ],
      },
    };
    expect(parseSession(JSON.stringify(badOverlay))).toBeNull();
  });

  it("returns null for a box overlay missing a required geometry field", () => {
    const badBox = {
      version: 1,
      scene: {
        items: [],
        overlays: [
          // `w` missing
          {
            id: "b",
            kind: "box",
            start: 0,
            end: 1,
            color: "#f00",
            x: 0,
            y: 0,
            h: 1,
            stroke: 1,
            seed: 0,
          },
        ],
      },
    };
    expect(parseSession(JSON.stringify(badBox))).toBeNull();
  });

  it("returns null for an arrow overlay missing a required endpoint field", () => {
    const badArrow = {
      version: 1,
      scene: {
        items: [],
        overlays: [
          // `x2` missing
          {
            id: "a",
            kind: "arrow",
            start: 0,
            end: 1,
            color: "#0f0",
            x1: 0,
            y1: 0,
            y2: 1,
            stroke: 2,
            seed: 7,
          },
        ],
      },
    };
    expect(parseSession(JSON.stringify(badArrow))).toBeNull();
  });

  it("returns null for a text overlay where size is not a number", () => {
    const badText = {
      version: 1,
      scene: {
        items: [],
        overlays: [
          {
            id: "t",
            kind: "text",
            start: 0,
            end: 2,
            color: "#00f",
            x: 0,
            y: 0,
            text: "hi",
            size: "big",
          },
        ],
      },
    };
    expect(parseSession(JSON.stringify(badText))).toBeNull();
  });

  it("returns null for a slide item with non-numeric duration", () => {
    const badSlide = {
      version: 1,
      scene: {
        items: [
          {
            id: "s",
            kind: "slide",
            assetId: "a",
            duration: "three",
            naturalWidth: 100,
            naturalHeight: 100,
          },
        ],
        overlays: [],
      },
    };
    expect(parseSession(JSON.stringify(badSlide))).toBeNull();
  });

  it("returns null when the scene is not an object", () => {
    expect(parseSession(JSON.stringify({ version: 1, scene: null }))).toBeNull();
    expect(parseSession(JSON.stringify({ version: 1, scene: 42 }))).toBeNull();
  });
});

// ── v2 fields (plans/video-editor-v2/07) ─────────────────────────────────────

const ZOOM = {
  id: "auto-4600",
  start: 4.6,
  end: 7,
  scale: 2,
  mode: "follow" as const,
  anchor: null,
  smoothing: 70,
  origin: "auto" as const,
  trigger: "click" as const,
};

const BLUR = {
  id: "r1",
  kind: "blur" as const,
  start: 1,
  end: 6,
  rect: { x: 0.1, y: 0.1, w: 0.3, h: 0.1 },
  intensity: 70,
  style: "gaussian" as const,
};

const COVER = {
  id: "r2",
  kind: "cover" as const,
  start: 2,
  end: 4,
  rect: { x: 0.5, y: 0.5, w: 0.2, h: 0.2 },
  fill: "#18181b",
  label: "API key",
};

describe("parseSession — v2 fields", () => {
  it("round-trips zoom segments, redactions and sensitivity", () => {
    const scene: VideoScene = {
      ...initialScene(10),
      zoomSegments: [ZOOM],
      redactions: [BLUR, COVER],
      zoomSensitivity: 80,
    };
    const result = parseSession(serializeSession(scene))!;
    expect(result.hasZoomData).toBe(true);
    expect(result.scene.zoomSegments).toEqual([ZOOM]);
    expect(result.scene.redactions).toEqual([BLUR, COVER]);
    expect(result.scene.zoomSensitivity).toBe(80);
  });

  it("round-trips a zoom segment's motion preset", () => {
    const scene: VideoScene = {
      ...initialScene(10),
      zoomSegments: [{ ...ZOOM, preset: "cinematic" }],
    };
    expect(parseSession(serializeSession(scene))!.scene.zoomSegments[0].preset).toBe("cinematic");
  });

  it("opens a zoom saved without a preset, leaving it absent so smoothing decides", () => {
    const scene: VideoScene = { ...initialScene(10), zoomSegments: [ZOOM] };
    const parsed = parseSession(serializeSession(scene))!.scene.zoomSegments[0];
    expect("preset" in parsed).toBe(false);
  });

  it("ignores an unknown preset instead of refusing the session", () => {
    const json = JSON.stringify({
      version: 1,
      scene: { ...initialScene(10), zoomSegments: [{ ...ZOOM, preset: "warp" }] },
    });
    const parsed = parseSession(json)!.scene.zoomSegments;
    expect(parsed).toHaveLength(1);
    expect("preset" in parsed[0]).toBe(false);
  });

  it("opens a pre-v2 session with defaults and hasZoomData = false", () => {
    const old = JSON.stringify({ version: 1, scene: { items: [CLIP_ITEM], overlays: [] } });
    const result = parseSession(old)!;
    expect(result.hasZoomData).toBe(false);
    expect(result.scene.zoomSegments).toEqual([]);
    expect(result.scene.redactions).toEqual([]);
    expect(result.scene.zoomSensitivity).toBe(ZOOM_DEFAULTS.sensitivity);
  });

  it("opens a session without motionBlur with it off, so a saved project does not change", () => {
    const old = JSON.stringify({ version: 1, scene: { items: [CLIP_ITEM], overlays: [] } });
    expect(parseSession(old)!.scene.motionBlur).toBeFalsy();
  });

  it("round-trips motionBlur as an additive version 1 key", () => {
    const scene = { ...initialScene(10), motionBlur: true };
    const json = serializeSession(scene);
    expect(JSON.parse(json).version).toBe(1);
    expect(parseSession(json)!.scene.motionBlur).toBe(true);
    const off = serializeSession({ ...scene, motionBlur: false });
    expect(parseSession(off)!.scene.motionBlur).toBeFalsy();
  });

  it("ignores a motionBlur of the wrong type instead of rejecting the session", () => {
    const json = JSON.stringify({
      version: 1,
      scene: { items: [CLIP_ITEM], overlays: [], motionBlur: "yes" },
    });
    expect(parseSession(json)!.scene.motionBlur).toBeFalsy();
  });

  it("clamps a too-weak blur intensity on load", () => {
    const json = JSON.stringify({
      version: 1,
      scene: { items: [CLIP_ITEM], overlays: [], redactions: [{ ...BLUR, intensity: 5 }] },
    });
    expect((parseSession(json)!.scene.redactions[0] as typeof BLUR).intensity).toBe(40);
  });

  it("clamps scale and replaces an unknown cover fill", () => {
    const json = JSON.stringify({
      version: 1,
      scene: {
        items: [CLIP_ITEM],
        overlays: [],
        zoomSegments: [{ ...ZOOM, scale: 9 }],
        redactions: [{ ...COVER, fill: "red" }],
      },
    });
    const { scene } = parseSession(json)!;
    expect(scene.zoomSegments[0].scale).toBe(4);
    expect((scene.redactions[0] as typeof COVER).fill).toBe("#18181b");
  });

  it("drops an overlapping zoom instead of rejecting the whole session", () => {
    const json = JSON.stringify({
      version: 1,
      scene: {
        items: [CLIP_ITEM],
        overlays: [],
        zoomSegments: [
          ZOOM,
          { ...ZOOM, id: "overlaps", start: 6, end: 9 },
          { ...ZOOM, id: "clear", start: 9, end: 12 },
        ],
      },
    });
    expect(parseSession(json)!.scene.zoomSegments.map((z) => z.id)).toEqual(["auto-4600", "clear"]);
  });

  it.each([
    ["zoom with end <= start", { zoomSegments: [{ ...ZOOM, end: 4 }] }],
    ["zoom shorter than ZOOM_LIMITS.minSeconds", { zoomSegments: [{ ...ZOOM, end: 5.1 }] }],
    ["zoom with bad mode", { zoomSegments: [{ ...ZOOM, mode: "orbit" }] }],
    ["zoom with bad anchor", { zoomSegments: [{ ...ZOOM, anchor: { x: "a" } }] }],
    ["redaction of unknown kind", { redactions: [{ ...BLUR, kind: "smudge" }] }],
    ["redaction with empty rect", { redactions: [{ ...BLUR, rect: { x: 0, y: 0, w: 0, h: 1 } }] }],
    ["non-array zoomSegments", { zoomSegments: "nope" }],
    ["non-numeric sensitivity", { zoomSensitivity: "high" }],
  ])("rejects %s", (_label: string, extra: object) => {
    const json = JSON.stringify({
      version: 1,
      scene: { items: [CLIP_ITEM], overlays: [], ...extra },
    });
    expect(parseSession(json)).toBeNull();
  });
});

describe("audio edits", () => {
  const withScene = (scene: Record<string, unknown>) =>
    parseSession(
      JSON.stringify({ version: 1, scene: { items: [CLIP_ITEM], overlays: [], ...scene } }),
    );

  it("loads a session saved before muting existed as nothing muted", () => {
    // The whole point of additive fields: an old .edit.json must still open.
    const parsed = withScene({});
    expect(parsed?.scene.audioMuted).toBe(false);
    expect(parsed?.scene.mutedRanges).toEqual([]);
  });

  it("keeps a stored whole-video mute", () => {
    expect(withScene({ audioMuted: true })?.scene.audioMuted).toBe(true);
  });

  it("keeps stored ranges, overlaps included", () => {
    const ranges = [
      { id: "a", sourceStart: 10, sourceEnd: 15 },
      { id: "b", sourceStart: 12, sourceEnd: 20 },
    ];
    expect(withScene({ mutedRanges: ranges })?.scene.mutedRanges).toEqual(ranges);
  });

  it.each([
    ["a reversed range", { id: "a", sourceStart: 15, sourceEnd: 10 }],
    ["a zero-width range", { id: "a", sourceStart: 10, sourceEnd: 10 }],
    ["a negative start", { id: "a", sourceStart: -1, sourceEnd: 5 }],
    ["a range with no id", { sourceStart: 1, sourceEnd: 5 }],
    ["a non-numeric bound", { id: "a", sourceStart: "1", sourceEnd: 5 }],
  ])("rejects %s rather than repairing it", (_label, range) => {
    expect(withScene({ mutedRanges: [range] })).toBeNull();
  });

  it("rejects a non-boolean audioMuted", () => {
    expect(withScene({ audioMuted: "yes" })).toBeNull();
  });
});

describe("webcam layer", () => {
  const LAYOUT = {
    shape: "circle",
    cornerRadius: 0.18,
    size: 0.25,
    position: { x: 0.12, y: 0.82 },
    mirrored: true,
    framing: { zoom: 1.5, x: 0.2, y: -0.2 },
    scaleDuringZoom: 0.7,
    shadow: true,
  };
  const HIDDEN = { id: "h", start: 2, end: 4, mode: "hidden" };
  const OVERRIDE = { id: "o", start: 6, end: 9, mode: "override", layout: { size: 0.4 } };
  const withWebcam = (webcam: unknown) =>
    parseSession(
      JSON.stringify({
        version: 1,
        scene: { items: [CLIP_ITEM], overlays: [], webcam },
      }),
    );
  const segments = (list: unknown[]) => withWebcam({ layout: LAYOUT, segments: list });

  it("round-trips the layer", () => {
    const scene: VideoScene = {
      ...initialScene(10),
      webcam: { layout: LAYOUT as never, segments: [HIDDEN, OVERRIDE] as never },
    };
    expect(parseSession(serializeSession(scene))!.scene.webcam).toEqual(scene.webcam);
  });

  it("opens a camera size no S, M or L button has at that size, and saving never rewrites it", () => {
    // 0.27 sits between M (0.22) and L (0.33): no button is pressed for it, and it stays 0.27.
    const scene: VideoScene = {
      ...initialScene(10),
      webcam: { layout: { ...LAYOUT, size: 0.27 } as never, segments: [] },
    };
    const first = parseSession(serializeSession(scene))!.scene;
    expect(first.webcam!.layout.size).toBe(0.27);
    expect(parseSession(serializeSession(first))!.scene.webcam!.layout.size).toBe(0.27);
    expect(webcamSizePreset(first.webcam!.layout.size)).toBeNull();
  });

  it("opens a layer saved before the corner slider with today's 18 % corner", () => {
    const { cornerRadius: _cornerRadius, ...before } = LAYOUT as Record<string, unknown>;
    const scene: VideoScene = {
      ...initialScene(10),
      webcam: { layout: before as never, segments: [] },
    };
    expect(parseSession(serializeSession(scene))!.scene.webcam!.layout.cornerRadius).toBe(0.18);
  });

  it("keeps a rectangle and its corner, clamped", () => {
    const scene: VideoScene = {
      ...initialScene(10),
      webcam: {
        layout: { ...LAYOUT, shape: "rectangle", cornerRadius: 0.9 } as never,
        segments: [],
      },
    };
    const layout = parseSession(serializeSession(scene))!.scene.webcam!.layout;
    expect(layout.shape).toBe("rectangle");
    expect(layout.cornerRadius).toBe(0.5);
  });

  it("opens the frozen pre-webcam session with every edit intact and no layer (W6)", () => {
    const parsed = parseSession(SESSION_BEFORE_WEBCAM)!;
    expect(parsed).not.toBeNull();
    expect(parsed.hasZoomData).toBe(true);
    expect(parsed.scene.webcam).toBeNull();
    expect(parsed.scene.items.map((i) => i.id)).toEqual(["clip-a", "clip-b"]);
    expect(parsed.scene.zoomSegments.map((z) => z.id)).toEqual(["zoom-1"]);
    expect(parsed.scene.redactions.map((r) => r.id)).toEqual(["cover-1"]);
    expect(parsed.scene.mutedRanges).toEqual([{ id: "mute-1", sourceStart: 20, sourceEnd: 22 }]);
  });

  it("opens a session saved before the webcam, and a null one, with no layer", () => {
    const old = JSON.stringify({ version: 1, scene: { items: [CLIP_ITEM], overlays: [] } });
    expect(parseSession(old)!.scene.webcam).toBeNull();
    expect(withWebcam(null)!.scene.webcam).toBeNull();
  });

  it("is additive: a build that does not know the key finds a valid version-1 session", () => {
    const json = serializeSession({
      ...initialScene(10),
      webcam: { layout: LAYOUT as never, segments: [] },
    });
    const raw = JSON.parse(json) as { version: number; scene: Record<string, unknown> };
    expect(raw.version).toBe(1);
    const { webcam: _ignored, ...rest } = raw.scene;
    expect(parseSession(JSON.stringify({ version: 1, scene: rest }))).not.toBeNull();
  });

  it("clamps out-of-range layout numbers on load", () => {
    const layer = withWebcam({
      layout: {
        ...LAYOUT,
        size: 3,
        position: { x: -2, y: 5 },
        scaleDuringZoom: 0,
        framing: { zoom: 9, x: 4, y: -4 },
      },
      segments: [],
    })!.scene.webcam!;
    expect(layer.layout).toMatchObject({
      size: 0.9,
      position: { x: 0, y: 1 },
      scaleDuringZoom: 0.3,
      framing: { zoom: 3, x: 1, y: -1 },
    });
  });

  it("clamps an override's numbers too, and ignores the layout of a hidden segment", () => {
    const layer = segments([
      { ...OVERRIDE, layout: { size: 0.01, position: { x: 2, y: 0.5 } } },
      { ...HIDDEN, layout: { size: 0.3 } },
    ])!.scene.webcam!;
    expect(layer.segments).toEqual([
      { id: "h", start: 2, end: 4, mode: "hidden" },
      {
        id: "o",
        start: 6,
        end: 9,
        mode: "override",
        layout: { size: 0.12, position: { x: 1, y: 0.5 } },
      },
    ]);
  });

  it("sorts segments and drops the ones that overlap the one before", () => {
    const layer = segments([OVERRIDE, { id: "late", start: 8, end: 10, mode: "hidden" }, HIDDEN])!
      .scene.webcam!;
    expect(layer.segments.map((s) => s.id)).toEqual(["h", "o"]);
  });

  it.each([
    ["a non-object layer", "nope"],
    ["a layer without a layout", { segments: [] }],
    ["a layout with a bad shape", { layout: { ...LAYOUT, shape: "star" }, segments: [] }],
    ["a layout with a non-numeric size", { layout: { ...LAYOUT, size: "big" }, segments: [] }],
    ["a layout with a non-boolean mirror", { layout: { ...LAYOUT, mirrored: 1 }, segments: [] }],
    ["a layout with a bad position", { layout: { ...LAYOUT, position: { x: 0 } }, segments: [] }],
    ["non-array segments", { layout: LAYOUT, segments: {} }],
  ])("loads the session without the layer for %s", (_label: string, webcam: unknown) => {
    // The cuts and zooms are worth more than a layer the sidecar can re-seed.
    const parsed = parseSession(
      JSON.stringify({
        version: 1,
        scene: { items: [CLIP_ITEM], overlays: [], zoomSegments: [ZOOM], webcam },
      }),
    );
    expect(parsed).not.toBeNull();
    expect(parsed!.scene.zoomSegments).toEqual([ZOOM]);
    expect(parsed!.scene.webcam).toBeNull();
  });

  it.each([
    ["a bad mode", { ...HIDDEN, mode: "fade" }],
    ["a length under the minimum", { ...HIDDEN, end: 2.5 }],
    ["no id", { start: 1, end: 3, mode: "hidden" }],
    ["an override with a bad field", { ...OVERRIDE, layout: { shadow: "yes" } }],
  ])("drops only the segment with %s and keeps the layer", (_label: string, bad: unknown) => {
    const layer = segments([bad, { id: "ok", start: 30, end: 33, mode: "hidden" }])!.scene.webcam!;
    expect(layer.layout).toMatchObject({ size: 0.25 });
    expect(layer.segments.map((s) => s.id)).toEqual(["ok"]);
  });

  describe("transition", () => {
    const withTransition = (transition: unknown) =>
      segments([{ ...OVERRIDE, transition }])!.scene.webcam!.segments[0]!;

    it("round-trips kind, duration and easing", () => {
      const transition = { kind: "slide", ms: 900, easing: "ease-out" } as const;
      const scene: VideoScene = {
        ...initialScene(10),
        webcam: {
          layout: LAYOUT as never,
          segments: [{ ...OVERRIDE, transition }] as never,
        },
      };
      const loaded = parseSession(serializeSession(scene))!.scene.webcam!.segments[0]!;
      expect(loaded.transition).toEqual(transition);
      const cut = { kind: "cut", ms: 300, easing: "linear" } as const;
      expect(withTransition(cut).transition).toEqual(cut);
    });

    it.each([
      ["a bad kind", { kind: "wipe", ms: 900, easing: "linear" }, { kind: "slide" }],
      ["a non-numeric duration", { kind: "cut", ms: "slow", easing: "linear" }, { ms: 700 }],
      [
        "a null duration (NaN saved as JSON)",
        { kind: "cut", ms: null, easing: "linear" },
        { ms: 700 },
      ],
      ["an unknown easing", { kind: "cut", ms: 900, easing: "bounce" }, { easing: "back" }],
    ])("loads %s as the default for that field only", (_label, raw, expected) => {
      const loaded = withTransition(raw).transition!;
      expect(loaded).toMatchObject(expected);
      expect(loaded).toEqual({ kind: "cut", ms: 900, easing: "linear", ...expected });
    });

    it("clamps the duration to the limits", () => {
      expect(withTransition({ kind: "slide", ms: 20, easing: "back" }).transition!.ms).toBe(100);
      expect(withTransition({ kind: "slide", ms: 90000, easing: "back" }).transition!.ms).toBe(
        2000,
      );
    });

    it("ignores a transition that is not an object, so the block is a Cut", () => {
      for (const bad of ["slide", 7, null, true, []]) {
        expect(withTransition(bad).transition).toBeUndefined();
      }
    });

    it("never gives a hidden segment a transition", () => {
      const hidden = segments([
        { ...HIDDEN, transition: { kind: "slide", ms: 700, easing: "back" } },
      ])!.scene.webcam!.segments[0]!;
      expect(hidden).toEqual(HIDDEN);
    });

    it("opens a session saved before transitions with every block as a Cut, other fields intact", () => {
      const layer = segments([HIDDEN, OVERRIDE])!.scene.webcam!;
      expect(layer.segments).toEqual([HIDDEN, OVERRIDE]);
      expect(layer.segments.every((s) => s.transition === undefined)).toBe(true);
      expect(
        parseSession(
          serializeSession(
            parseSession(
              JSON.stringify({
                version: 1,
                scene: {
                  items: [CLIP_ITEM],
                  overlays: [],
                  webcam: { layout: LAYOUT, segments: [HIDDEN, OVERRIDE] },
                },
              }),
            )!.scene,
          ),
        )!.scene.webcam!.segments,
      ).toEqual([HIDDEN, OVERRIDE]);
    });

    it("keeps a block's size and shape through load and save, next to its transition", () => {
      const block = {
        ...OVERRIDE,
        layout: { position: { x: 0.8, y: 0.2 }, size: 0.4, shape: "rounded", cornerRadius: 0.3 },
        transition: { kind: "slide", ms: 700, easing: "back" },
      };
      const scene = segments([block])!.scene;
      const reopened = parseSession(serializeSession(scene))!.scene.webcam!.segments[0]!;
      expect(reopened).toEqual(block);
    });
  });

  describe("sessions saved before camera parts", () => {
    const POSITION = { x: 0.8, y: 0.2 };
    const reopen = (list: unknown[]) => {
      const scene = segments(list)!.scene;
      return parseSession(serializeSession(scene))!.scene;
    };

    it("opens a session from the first version, a block with a 700 ms back slide, unchanged", () => {
      const block = {
        ...OVERRIDE,
        layout: { position: POSITION },
        transition: { kind: "slide", ms: 700, easing: "back" },
      };
      const scene = reopen([HIDDEN, block]);
      expect(scene.webcam!.segments).toEqual([HIDDEN, block]);
      expect(scene.webcam!.layout).toMatchObject({ size: 0.25 });
    });

    it("opens a session from a released version, blocks with their own shape and size, untouched", () => {
      const custom = {
        id: "c",
        start: 12,
        end: 16,
        mode: "override",
        layout: { shape: "rounded", size: 0.5, cornerRadius: 0.3, position: POSITION },
      };
      const other = {
        id: "d",
        start: 20,
        end: 24,
        mode: "override",
        layout: { shape: "rectangle", size: 0.3 },
      };
      const scene = reopen([HIDDEN, OVERRIDE, custom, other]);
      expect(scene.webcam!.segments.map((s) => s.id)).toEqual(["h", "o", "c", "d"]);
      expect(scene.webcam!.segments).toEqual([HIDDEN, OVERRIDE, custom, other]);
    });

    it("a saved slide without an easing plays as Bounce (back), not as the new default", () => {
      const block = {
        ...OVERRIDE,
        layout: { position: POSITION },
        transition: { kind: "slide", ms: 700 },
      };
      const scene = reopen([block]);
      expect(scene.webcam!.segments[0]!.transition).toEqual({
        kind: "slide",
        ms: 700,
        easing: "back",
      });
      // The block starts at 6 s: the middle of its 700 ms window is 6.35 s.
      const midway = webcamStateAt(scene, 6.35)!;
      expect(midway.easing).toBe("back");
      expect(midway.progress).toBeCloseTo(easeValue("back", 0.5), 10);
      expect(midway.progress).toBeGreaterThan(1);
    });

    it("a block with a 500 ms ease-out slide opens unchanged and plays with that window and curve", () => {
      const block = {
        ...OVERRIDE,
        layout: { position: POSITION },
        transition: { kind: "slide", ms: 500, easing: "ease-out" },
      };
      const scene = reopen([block]);
      expect(scene.webcam!.segments[0]!.transition).toEqual({
        kind: "slide",
        ms: 500,
        easing: "ease-out",
      });
      // The block starts at 6 s: the middle of its 500 ms window is 6.25 s.
      const midway = webcamStateAt(scene, 6.25)!;
      expect(midway.from).not.toBeNull();
      expect(midway.easing).toBe("ease-out");
      expect(midway.progress).toBeCloseTo(easeValue("ease-out", 0.5), 10);
      // Past 500 ms it has settled, which a 700 ms window would not have.
      const settled = webcamStateAt(scene, 6.55)!;
      expect(settled.from).toBeNull();
      expect(settled.progress).toBe(1);
    });
  });

  it("accepts a segment a float short of the minimum, as the edge drag produces", () => {
    const start = 15.190612791990477;
    const end = 16.190612791990475;
    expect(end - start).toBeLessThan(1);
    const layer = segments([{ id: "d", start, end, mode: "hidden" }])!.scene.webcam!;
    expect(layer.segments).toHaveLength(1);
  });

  it("accepts a zoom a float short of the minimum, as the edge drag produces", () => {
    const start = 15.190612791990477;
    const end = 16.190612791990475;
    const json = JSON.stringify({
      version: 1,
      scene: { items: [CLIP_ITEM], overlays: [], zoomSegments: [{ ...ZOOM, start, end }] },
    });
    expect(parseSession(json)?.scene.zoomSegments).toHaveLength(1);
  });
});

// ── Background (NIW2-668, features/video-editor-background)
// ─────────────────────────────────────────────

describe("background", () => {
  const MAGENTA = { bg: "magenta", padding: 48, radius: 16, shadow: 24 } as const;
  const withBackground = (background: unknown) =>
    parseSession(
      JSON.stringify({
        version: 1,
        scene: { items: [CLIP_ITEM], overlays: [], background },
      }),
    );

  it("starts a fresh scene with no background", () => {
    expect(initialScene(10).background).toEqual(DEFAULT_BACKGROUND);
  });

  it("round-trips a background", () => {
    const scene: VideoScene = { ...initialScene(10), items: [CLIP_ITEM], background: MAGENTA };
    expect(parseSession(serializeSession(scene))!.scene.background).toEqual(MAGENTA);
  });

  it("keeps the numbers stored under none, so choosing a preset again restores them", () => {
    const stored = { bg: "none", padding: 48, radius: 16, shadow: 24 } as const;
    expect(withBackground(stored)!.scene.background).toEqual(stored);
  });

  it("opens a session saved before backgrounds with the default, edits intact", () => {
    // `withWebcam`-style: no `background` key at all, as every session written until now.
    const old = JSON.stringify({ version: 1, scene: { items: [CLIP_ITEM], overlays: [] } });
    const parsed = parseSession(old)!;
    expect(parsed.scene.background).toEqual(DEFAULT_BACKGROUND);
    expect(parsed.scene.items).toEqual([CLIP_ITEM]);
    // And the frozen pre-webcam session, the oldest shape the parser still reads.
    expect(parseSession(SESSION_BEFORE_WEBCAM)!.scene.background).toEqual(DEFAULT_BACKGROUND);
  });

  it("is additive: the file stays version 1 and every key an older build reads is unchanged", () => {
    // An older build reads `version`, `scene.items`, `scene.overlays` and the keys of the
    // earlier features by name and ignores any other, so a new key cannot make it reject
    // the file; this pins that the new key is the ONLY difference.
    const scene: VideoScene = { ...initialScene(10), items: [CLIP_ITEM], background: MAGENTA };
    const written = JSON.parse(serializeSession(scene)) as {
      version: number;
      scene: Record<string, unknown>;
    };
    expect(written.version).toBe(1);
    const { background, ...earlier } = written.scene;
    expect(background).toEqual(MAGENTA);
    const without = JSON.parse(serializeSession({ ...scene, background: undefined })) as {
      scene: Record<string, unknown>;
    };
    expect(earlier).toEqual(without.scene);
  });

  it("clamps each number to the screenshot editor's range", () => {
    const parsed = withBackground({ bg: "ocean", padding: 999, radius: 999, shadow: 999 })!;
    expect(parsed.scene.background).toEqual({
      bg: "ocean",
      padding: PADDING_RANGE.max,
      radius: RADIUS_RANGE.max,
      shadow: SHADOW_RANGE.max,
    });
    expect(
      withBackground({ bg: "ocean", padding: -5, radius: -5, shadow: -5 })!.scene.background,
    ).toEqual({ bg: "ocean", padding: 0, radius: 0, shadow: 0 });
  });

  it("turns an unknown preset into none and a non-finite number into 0", () => {
    const parsed = withBackground({ bg: "wallpaper", padding: null, radius: "16", shadow: 24 })!;
    expect(parsed.scene.background).toEqual({ bg: "none", padding: 0, radius: 0, shadow: 24 });
  });

  it.each([["red"], [42], [[MAGENTA]], [true]])(
    "loads the session with the default when the key is %j, instead of rejecting it",
    (background: unknown) => {
      const parsed = withBackground(background);
      expect(parsed).not.toBeNull();
      expect(parsed!.scene.background).toEqual(DEFAULT_BACKGROUND);
      expect(parsed!.scene.items).toEqual([CLIP_ITEM]);
    },
  );
});

describe("floating images (media)", () => {
  const IMAGE = {
    id: "m1",
    kind: "image" as const,
    assetId: "asset-uuid-2",
    naturalWidth: 1600,
    naturalHeight: 900,
    anchor: { kind: "source" as const, time: 4 },
    duration: 10,
    box: { x: 0.5, y: 0.5, width: 1 },
    z: 0,
    fadeInMs: 200,
    fadeOutMs: 200,
  };
  const withMedia = (media: unknown) =>
    parseSession(
      JSON.stringify({
        version: 1,
        scene: { items: [CLIP_ITEM], overlays: [], media },
      }),
    );

  it("round-trips floating images, anchors and all", () => {
    const onSlide = {
      ...IMAGE,
      id: "m2",
      z: 1,
      anchor: { kind: "item" as const, itemId: "slide-1", offset: 1.5 },
    };
    const scene: VideoScene = { ...initialScene(10), items: [CLIP_ITEM], media: [IMAGE, onSlide] };
    expect(parseSession(serializeSession(scene))!.scene.media).toEqual([IMAGE, onSlide]);
  });

  it("opens a session saved before floating images with no media key", () => {
    const parsed = parseSession(SESSION_BEFORE_WEBCAM)!;
    expect(parsed.scene.media).toBeUndefined();
    expect(Object.keys(parsed.scene)).not.toContain("media");
  });

  it("drops one malformed item and keeps the session and the rest", () => {
    const parsed = withMedia([IMAGE, { ...IMAGE, id: "bad", assetId: 7 }, "nope"])!;
    expect(parsed.scene.media!.map((m) => m.id)).toEqual(["m1"]);
  });

  it("ignores a media field that is not a list", () => {
    expect(withMedia("nope")!.scene.media).toBeUndefined();
  });

  it("drops items with an unknown anchor kind or a non-positive duration", () => {
    const parsed = withMedia([
      { ...IMAGE, id: "a", anchor: { kind: "elsewhere" } },
      { ...IMAGE, id: "b", duration: 0 },
      { ...IMAGE, id: "c", naturalWidth: 0 },
    ])!;
    expect(parsed.scene.media).toEqual([]);
  });

  it("clamps the box and the fades into their ranges", () => {
    const parsed = withMedia([
      { ...IMAGE, box: { x: 4, y: -1, width: 9 }, fadeInMs: 99999, fadeOutMs: -5 },
    ])!;
    const [item] = parsed.scene.media!;
    expect(item.box).toEqual({ x: 1, y: 0, width: 1 });
    expect([item.fadeInMs, item.fadeOutMs]).toEqual([2000, 0]);
  });

  it("keeps a fitted box narrower than the drag minimum through a save and reopen", () => {
    // A 400x6000 image fitted into a 1600x900 picture is 0.0375 wide: valid, and narrower than
    // the 0.05 floor a drag respects.
    const tall = {
      ...IMAGE,
      naturalWidth: 400,
      naturalHeight: 6000,
      box: { x: 0.5, y: 0.5, width: 0.0375 },
    };
    const scene: VideoScene = { ...initialScene(10), items: [CLIP_ITEM], media: [tall] };
    expect(parseSession(serializeSession(scene))!.scene.media![0].box.width).toBe(0.0375);
  });

  it("drops an item whose box width is zero or negative", () => {
    const parsed = withMedia([
      { ...IMAGE, id: "zero", box: { x: 0.5, y: 0.5, width: 0 } },
      { ...IMAGE, id: "neg", box: { x: 0.5, y: 0.5, width: -0.2 } },
      IMAGE,
    ])!;
    expect(parsed.scene.media!.map((m) => m.id)).toEqual(["m1"]);
  });

  it("makes z unique, keeping the saved front-to-back order", () => {
    const parsed = withMedia([
      { ...IMAGE, id: "a", z: 5 },
      { ...IMAGE, id: "b", z: 5 },
      { ...IMAGE, id: "c", z: 2 },
    ])!;
    const media = parsed.scene.media!;
    expect(new Set(media.map((m) => m.z)).size).toBe(3);
    const byZ = [...media].sort((x, y) => x.z - y.z).map((m) => m.id);
    expect(byZ).toEqual(["c", "a", "b"]);
  });

  it("drops a repeated id", () => {
    expect(withMedia([IMAGE, { ...IMAGE, z: 3 }])!.scene.media).toHaveLength(1);
  });
});

describe("joined recordings (session version 2, features/video-editor-timeline)", () => {
  const SOURCE_B: SceneSource = {
    id: "src-b",
    assetId: "lib-b",
    title: "Recording B",
    offset: 3600,
    durationSeconds: 20,
    width: 1280,
    height: 720,
  };
  const twoRecordings = (sources: SceneSource[] = [SOURCE_B]): VideoScene => ({
    ...initialScene(10),
    items: [CLIP_ITEM, { id: "clip-b", kind: "clip", sourceStart: 3600, sourceEnd: 3620 }],
    sources,
  });
  const v2 = (sources: unknown): string =>
    JSON.stringify({
      version: 2,
      scene: { items: [CLIP_ITEM], overlays: [], ...(sources === undefined ? {} : { sources }) },
    });

  it("round-trips a two-recording scene as version 2", () => {
    const scene = twoRecordings();
    const json = serializeSession(scene);
    expect(JSON.parse(json).version).toBe(2);
    const parsed = parseSession(json)!;
    expect(parsed.version).toBe(2);
    expect(parsed.scene).toEqual(scene);
  });

  it("writes a scene without sources byte for byte as before: version 1, no sources key", () => {
    const scene: VideoScene = {
      ...initialScene(10),
      items: [CLIP_ITEM, SLIDE_ITEM],
      overlays: [BOX_OVERLAY],
      redactions: [],
    };
    expect(serializeSession(scene)).toBe(JSON.stringify({ version: 1, scene }));
    expect(serializeSession(scene)).not.toContain("sources");
    // An emptied list is the same as none: still version 1, still no key.
    const emptied = serializeSession({ ...scene, sources: [] });
    expect(emptied).toBe(JSON.stringify({ version: 1, scene }));
  });

  it("still opens the frozen pre-webcam session unchanged", () => {
    const parsed = parseSession(SESSION_BEFORE_WEBCAM)!;
    expect(parsed.version).toBe(1);
    expect(parsed.scene.sources).toBeUndefined();
  });

  it("returns null for version 2 without sources, or with an empty list", () => {
    expect(parseSession(v2(undefined))).toBeNull();
    expect(parseSession(v2([]))).toBeNull();
  });

  it("returns null for version 3", () => {
    expect(
      parseSession(
        JSON.stringify({ version: 3, scene: JSON.parse(serializeSession(twoRecordings())).scene }),
      ),
    ).toBeNull();
  });

  it("returns null for overlapping sources", () => {
    const overlapping = [SOURCE_B, { ...SOURCE_B, id: "src-c", offset: 3610 }];
    expect(parseSession(v2(overlapping))).toBeNull();
    expect(parseSession(serializeSession(twoRecordings(overlapping)))).toBeNull();
  });

  it("returns null for ranges that touch, or a joined range at offset 0", () => {
    const end = SOURCE_B.offset + SOURCE_B.durationSeconds;
    expect(parseSession(v2([SOURCE_B, { ...SOURCE_B, id: "src-c", offset: end }]))).toBeNull();
    expect(parseSession(v2([{ ...SOURCE_B, offset: 0 }]))).toBeNull();
  });

  it("returns null for a joined range inside or touching the opened recording's", () => {
    expect(parseSession(v2([{ ...SOURCE_B, offset: 5 }]), 20)).toBeNull();
    expect(parseSession(v2([{ ...SOURCE_B, offset: 20 }]), 20)).toBeNull();
    expect(parseSession(v2([SOURCE_B]), SOURCE_B.offset - 1)).not.toBeNull();
  });

  it("returns null for a joined recording shorter than the shortest clip", () => {
    expect(parseSession(v2([{ ...SOURCE_B, durationSeconds: 0.05 }]))).toBeNull();
  });

  it("accepts sources given out of order and ranges that do not overlap", () => {
    const parsed = parseSession(v2([{ ...SOURCE_B, id: "c", offset: 7200 }, SOURCE_B]));
    expect(parsed!.scene.sources!.map((s) => s.id)).toEqual(["c", "src-b"]);
  });

  it("returns null for a malformed source", () => {
    expect(parseSession(v2("nope"))).toBeNull();
    expect(parseSession(v2([null]))).toBeNull();
    expect(parseSession(v2([{ ...SOURCE_B, id: 3 }]))).toBeNull();
    expect(parseSession(v2([{ ...SOURCE_B, assetId: undefined }]))).toBeNull();
    expect(parseSession(v2([{ ...SOURCE_B, title: undefined }]))).toBeNull();
    expect(parseSession(v2([{ ...SOURCE_B, offset: -1 }]))).toBeNull();
    expect(parseSession(v2([{ ...SOURCE_B, offset: "1" }]))).toBeNull();
    expect(parseSession(v2([{ ...SOURCE_B, durationSeconds: 0 }]))).toBeNull();
    expect(parseSession(v2([{ ...SOURCE_B, width: -1 }]))).toBeNull();
    expect(parseSession(v2([{ ...SOURCE_B, height: Number.NaN }]))).toBeNull();
  });

  it("returns null for a repeated source id", () => {
    expect(parseSession(v2([SOURCE_B, { ...SOURCE_B, offset: 7200 }]))).toBeNull();
  });

  it("ignores a sources key in a version 1 file, as an older build would", () => {
    const json = JSON.stringify({
      version: 1,
      scene: { items: [CLIP_ITEM], overlays: [], sources: [SOURCE_B] },
    });
    expect(parseSession(json)!.scene.sources).toBeUndefined();
  });
});
