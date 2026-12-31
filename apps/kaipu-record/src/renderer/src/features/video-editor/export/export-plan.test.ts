import { describe, expect, it } from "vitest";
import { joinedSource } from "../media-switch.fixture";
import { initialScene, type TrackItem } from "../scene";
import { WEBCAM_DEFAULTS } from "../webcam/webcam-model";
import { buildExportPlan, sliceExportPlan, withSourceDuration } from "./export-plan";

// Copied from timeline.test.ts — the same fixture factories, kept local so this
// test file has no cross-test-file coupling.
const clip = (id: string, sourceStart: number, sourceEnd: number): TrackItem => ({
  id,
  kind: "clip",
  sourceStart,
  sourceEnd,
});

const slide = (id: string, duration: number): TrackItem => ({
  id,
  kind: "slide",
  assetId: `asset-${id}`,
  duration,
  naturalWidth: 800,
  naturalHeight: 600,
});

describe("withSourceDuration — the recording's length (camera blocks, features/webcam)", () => {
  const scene = { ...initialScene(10), items: [clip("a", 5, 10)] };

  it("carries a usable source duration, through a range slice too", () => {
    const plan = withSourceDuration(buildExportPlan(scene), 10.4);
    expect(plan.sourceDurationSeconds).toBe(10.4);
    expect(sliceExportPlan(plan, 1, 3).sourceDurationSeconds).toBe(10.4);
  });

  it("carries nothing for a missing, zero or NaN length, so the plan is as it was", () => {
    for (const length of [undefined, 0, Number.NaN, -1, Infinity]) {
      expect("sourceDurationSeconds" in withSourceDuration(buildExportPlan(scene), length)).toBe(
        false,
      );
    }
  });
});

describe("buildExportPlan", () => {
  it("maps the track to contiguous render segments", () => {
    const plan = buildExportPlan({
      ...initialScene(1),
      items: [slide("s1", 3), clip("a", 0, 10), clip("b", 20, 25)],
      overlays: [],
    });
    expect(plan.totalDuration).toBe(18);
    expect(plan.segments).toEqual([
      { kind: "slide", timelineStart: 0, duration: 3, assetId: "asset-s1" },
      {
        kind: "clip",
        timelineStart: 3,
        duration: 10,
        sourceStart: 0,
        sourceEnd: 10,
        sourceId: null,
      },
      {
        kind: "clip",
        timelineStart: 13,
        duration: 5,
        sourceStart: 20,
        sourceEnd: 25,
        sourceId: null,
      },
    ]);
  });

  it("carries overlay windows in scene order", () => {
    const overlays = [
      {
        id: "o1",
        kind: "text",
        x: 0,
        y: 0,
        text: "hola",
        size: 19,
        color: "#000",
        start: 1,
        end: 4,
      },
    ] as const;
    const plan = buildExportPlan({
      ...initialScene(1),
      items: [clip("a", 0, 10)],
      overlays: [...overlays],
    });
    expect(plan.overlayWindows).toEqual([{ overlayId: "o1", start: 1, end: 4 }]);
  });

  it("throws on an empty timeline", () => {
    expect(() => buildExportPlan({ ...initialScene(1), items: [], overlays: [] })).toThrow();
  });

  it("carries only visible redactions, but flags a zoom even inside a cut (v2)", () => {
    const base = initialScene(30);
    const plan = buildExportPlan({
      ...base,
      items: [clip("a", 0, 10), clip("b", 20, 30)],
      redactions: [
        {
          id: "kept",
          kind: "cover",
          start: 2,
          end: 4,
          rect: { x: 0, y: 0, w: 1, h: 1 },
          fill: "#18181b",
          label: "",
        },
        {
          id: "cut",
          kind: "cover",
          start: 12,
          end: 18,
          rect: { x: 0, y: 0, w: 1, h: 1 },
          fill: "#18181b",
          label: "",
        },
      ],
      zoomSegments: [
        {
          id: "z",
          start: 12,
          end: 15,
          scale: 2,
          mode: "follow",
          anchor: null,
          smoothing: 70,
          origin: "auto",
          trigger: "click",
        },
      ],
    });
    expect(plan.redactions.map((r) => r.id)).toEqual(["kept"]);
    // The zoom lies in deleted footage, yet lookahead + ease-out still carry the camera
    // over the kept frames on either side of the cut — the preview zooms there, so the
    // export needs the path too.
    expect(plan.hasZoom).toBe(true);
  });
});

describe("audio edits reach the export plan", () => {
  it("carries nothing muted for a fresh scene", () => {
    const plan = buildExportPlan(initialScene(30));
    expect(plan.audio).toEqual({ audioMuted: false, mutedRanges: [] });
  });

  it("carries a whole-video mute", () => {
    const scene = { ...initialScene(30), audioMuted: true };
    expect(buildExportPlan(scene).audio.audioMuted).toBe(true);
  });

  it("keeps a range that sits entirely in deleted footage", () => {
    // Unlike redactions, ranges are not filtered by visibility: they are clipped
    // per segment at write time, so one inside a cut costs nothing and comes
    // back if the cut is undone.
    const scene = {
      ...initialScene(30),
      items: [clip("a", 0, 5), clip("b", 20, 30)],
      mutedRanges: [{ id: "m", sourceStart: 10, sourceEnd: 15 }],
    };
    expect(buildExportPlan(scene).audio.mutedRanges).toHaveLength(1);
  });
});

describe("buildExportPlan: the webcam layer", () => {
  it("carries the scene's webcam unfiltered, segments in deleted footage included", () => {
    const webcam = {
      layout: { ...WEBCAM_DEFAULTS },
      segments: [{ id: "h", start: 12, end: 14, mode: "hidden" as const }],
    };
    const plan = buildExportPlan({ ...initialScene(30), items: [clip("a", 0, 10)], webcam });
    expect(plan.webcam).toBe(webcam);
    expect(sliceExportPlan(plan, 2, 4).webcam).toBe(webcam);
  });

  it("is null for a recording without a webcam track", () => {
    expect(buildExportPlan({ ...initialScene(10), items: [clip("a", 0, 10)] }).webcam).toBeNull();
  });
});

describe("the background in the plan (NIW2-668)", () => {
  const scene = { ...initialScene(10), items: [clip("a", 0, 10)] };

  it("carries the scene's background, the default for a plain scene", () => {
    expect(buildExportPlan(scene).background).toEqual({
      bg: "none",
      padding: 0,
      radius: 0,
      shadow: 0,
    });
    const magenta = { bg: "magenta", padding: 48, radius: 16, shadow: 24 } as const;
    expect(buildExportPlan({ ...scene, background: magenta }).background).toEqual(magenta);
  });

  it("falls back to the default for a scene without the field", () => {
    const { background: _background, ...legacy } = scene;
    expect(buildExportPlan(legacy).background.bg).toBe("none");
  });

  it("keeps it through a GIF range slice", () => {
    const magenta = { bg: "magenta", padding: 48, radius: 16, shadow: 24 } as const;
    const plan = buildExportPlan({ ...scene, background: magenta });
    expect(sliceExportPlan(plan, 2, 4).background).toEqual(magenta);
  });
});

describe("motion blur in the plan", () => {
  const scene = { ...initialScene(10), items: [clip("a", 0, 10)] };

  it("is on when the scene has it on, and absent otherwise", () => {
    expect(buildExportPlan({ ...scene, motionBlur: true }).motionBlur).toBe(true);
    expect(buildExportPlan({ ...scene, motionBlur: false })).not.toHaveProperty("motionBlur");
    const { motionBlur: _motionBlur, ...legacy } = scene;
    expect(buildExportPlan(legacy)).not.toHaveProperty("motionBlur");
  });

  it("keeps it through a range slice", () => {
    const plan = buildExportPlan({ ...scene, motionBlur: true });
    expect(sliceExportPlan(plan, 2, 4).motionBlur).toBe(true);
  });
});

describe("buildExportPlan with two recordings", () => {
  // Opened [0, 100]; joined B at [3600, 3640]; the sequence goes a1 -> B -> a2.
  const twoRecordings = {
    ...initialScene(100),
    sources: [joinedSource("b", 3600, 40)],
    items: [clip("a1", 0, 10), clip("b", 3600, 3610), clip("a2", 50, 60)],
  };

  it("tells each clip which recording it reads, keeping axis ranges", () => {
    const plan = buildExportPlan(twoRecordings);
    expect(plan.segments).toEqual([
      {
        kind: "clip",
        timelineStart: 0,
        duration: 10,
        sourceStart: 0,
        sourceEnd: 10,
        sourceId: null,
      },
      {
        kind: "clip",
        timelineStart: 10,
        duration: 10,
        sourceStart: 3600,
        sourceEnd: 3610,
        sourceId: "b",
      },
      {
        kind: "clip",
        timelineStart: 20,
        duration: 10,
        sourceStart: 50,
        sourceEnd: 60,
        sourceId: null,
      },
    ]);
  });

  it("gives sourceId null to every clip of a scene without joined recordings", () => {
    const scene = {
      ...initialScene(1),
      items: [slide("s1", 3), clip("a", 0, 10), clip("b", 20, 25)],
    };
    const plan = buildExportPlan(scene);
    const clips = plan.segments.filter((s) => s.kind === "clip");
    expect(clips.map((s) => s.kind === "clip" && s.sourceId)).toEqual([null, null]);
    const stripped = {
      ...plan,
      segments: plan.segments.map((s) => {
        if (s.kind !== "clip") return s;
        const { sourceId: _ignored, ...rest } = s;
        return rest;
      }),
    };
    expect(stripped.segments).toEqual([
      { kind: "slide", timelineStart: 0, duration: 3, assetId: "asset-s1" },
      { kind: "clip", timelineStart: 3, duration: 10, sourceStart: 0, sourceEnd: 10 },
      { kind: "clip", timelineStart: 13, duration: 5, sourceStart: 20, sourceEnd: 25 },
    ]);
    expect(plan.totalDuration).toBe(18);
  });

  it("throws, naming the clip, for a clip that straddles the end of a joined recording", () => {
    expect(() => buildExportPlan({ ...twoRecordings, items: [clip("bad", 3630, 3650)] })).toThrow(
      /bad/,
    );
  });

  it("keeps the recording on a segment sliced across the cut into B", () => {
    const plan = buildExportPlan(twoRecordings);
    const sliced = sliceExportPlan(plan, 8, 13);
    expect(sliced.segments).toEqual([
      {
        kind: "clip",
        timelineStart: 0,
        duration: 2,
        sourceStart: 8,
        sourceEnd: 10,
        sourceId: null,
      },
      {
        kind: "clip",
        timelineStart: 2,
        duration: 3,
        sourceStart: 3600,
        sourceEnd: 3603,
        sourceId: "b",
      },
    ]);
  });
});
