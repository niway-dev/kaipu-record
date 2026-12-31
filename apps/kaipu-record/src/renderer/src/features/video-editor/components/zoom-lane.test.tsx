import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { TrackItem } from "../scene";
import { toLayout } from "../timeline";
import { type ZoomSegment } from "../zoom/zoom-model";
import { ZoomLane } from "./zoom-lane";

const items: TrackItem[] = [
  { id: "a", kind: "clip", sourceStart: 0, sourceEnd: 5 },
  { id: "b", kind: "clip", sourceStart: 10, sourceEnd: 20 },
];
const layout = toLayout(items);

const zoom = (partial: Partial<ZoomSegment>): ZoomSegment => ({
  id: "z",
  start: 1,
  end: 3,
  scale: 2,
  mode: "follow",
  anchor: null,
  smoothing: 70,
  origin: "auto",
  trigger: "click",
  ...partial,
});

describe("ZoomLane — empty state (PR 10 polish)", () => {
  it("shows the empty-state hint with zero zooms and a cursor track", () => {
    render(
      <ZoomLane
        layout={layout}
        segments={[]}
        selectedId={null}
        onSelect={vi.fn()}
        onEdgeDrag={vi.fn()}
        hasTrack
      />,
    );
    expect(screen.getByText(/no zooms yet/i)).toBeInTheDocument();
  });

  it("stays silent with zero zooms and no cursor track (the Detection panel explains that case)", () => {
    render(
      <ZoomLane
        layout={layout}
        segments={[]}
        selectedId={null}
        onSelect={vi.fn()}
        onEdgeDrag={vi.fn()}
      />,
    );
    expect(screen.queryByText(/no zooms yet/i)).toBeNull();
  });

  it("stays silent once a zoom exists, even with a track", () => {
    render(
      <ZoomLane
        layout={layout}
        segments={[zoom({})]}
        selectedId={null}
        onSelect={vi.fn()}
        onEdgeDrag={vi.fn()}
        hasTrack
      />,
    );
    expect(screen.queryByText(/no zooms yet/i)).toBeNull();
  });
});

describe("ZoomLane", () => {
  it("renders one block per visible piece and hides fully deleted zooms", () => {
    const { container } = render(
      <ZoomLane
        layout={layout}
        segments={[zoom({ id: "span", start: 4, end: 12 }), zoom({ id: "gone", start: 6, end: 9 })]}
        selectedId={null}
        onSelect={vi.fn()}
        onEdgeDrag={vi.fn()}
      />,
    );
    expect(container.querySelectorAll('[data-zoom-id="span"]')).toHaveLength(2);
    expect(container.querySelectorAll('[data-zoom-id="gone"]')).toHaveLength(0);
  });

  it("shows the level and a lock for fixed zooms", () => {
    const { container } = render(
      <ZoomLane
        layout={layout}
        segments={[zoom({ scale: 2.14, mode: "fixed", anchor: { x: 0.5, y: 0.5 } })]}
        selectedId={null}
        onSelect={vi.fn()}
        onEdgeDrag={vi.fn()}
      />,
    );
    expect(container.textContent).toContain("2.1×");
    expect(container.querySelector("svg")).not.toBeNull();
  });

  it("selects on click and exposes handles only on the real edges", () => {
    const onSelect = vi.fn();
    const { container, rerender } = render(
      <ZoomLane
        layout={layout}
        segments={[zoom({ start: 4, end: 12 })]}
        selectedId={null}
        onSelect={onSelect}
        onEdgeDrag={vi.fn()}
      />,
    );
    fireEvent.click(container.querySelector('[data-zoom-id="z"]')!);
    expect(onSelect).toHaveBeenCalledWith("z");
    rerender(
      <ZoomLane
        layout={layout}
        segments={[zoom({ start: 4, end: 12 })]}
        selectedId="z"
        onSelect={onSelect}
        onEdgeDrag={vi.fn()}
      />,
    );
    expect(container.querySelectorAll("[data-zoom-handle]")).toHaveLength(2);
  });

  it("omits the handle of an edge buried in deleted footage", () => {
    // start 6 s is inside the 5–10 s cut, so only the end edge is reachable.
    const { container } = render(
      <ZoomLane
        layout={layout}
        segments={[zoom({ start: 6, end: 12 })]}
        selectedId="z"
        onSelect={vi.fn()}
        onEdgeDrag={vi.fn()}
      />,
    );
    expect(container.querySelectorAll("[data-zoom-handle]")).toHaveLength(1);
    expect(container.querySelector('[data-zoom-handle="end"]')).not.toBeNull();
    expect(container.querySelector('[data-zoom-handle="start"]')).toBeNull();
  });

  it("drags an edge with start/move/end phases in source time", () => {
    const onEdgeDrag = vi.fn();
    const { container } = render(
      <ZoomLane
        layout={layout}
        segments={[zoom({})]}
        selectedId="z"
        onSelect={vi.fn()}
        onEdgeDrag={onEdgeDrag}
      />,
    );
    const lane = container.querySelector('[data-testid="zoom-lane"]') as HTMLElement;
    lane.getBoundingClientRect = () =>
      ({
        left: 0,
        width: 1500,
        top: 0,
        height: 40,
        right: 1500,
        bottom: 40,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }) as DOMRect;
    const end = container.querySelector('[data-zoom-handle="end"]') as HTMLElement;
    fireEvent.pointerDown(end, { pointerId: 1, clientX: 300 });
    fireEvent.pointerMove(end, { pointerId: 1, clientX: 900 }); // timeline 9 s → source 14 s
    fireEvent.pointerUp(end, { pointerId: 1, clientX: 900 });
    expect(onEdgeDrag.mock.calls).toEqual([
      ["z", "end", 3, "start"],
      ["z", "end", 14, "move"],
      ["z", "end", null, "end"],
    ]);
  });

  it("ends the drag when the pointer capture is lost, and only once", () => {
    const onEdgeDrag = vi.fn();
    const { container } = render(
      <ZoomLane
        layout={layout}
        segments={[zoom({})]}
        selectedId="z"
        onSelect={vi.fn()}
        onEdgeDrag={onEdgeDrag}
      />,
    );
    const end = container.querySelector('[data-zoom-handle="end"]') as HTMLElement;
    fireEvent.pointerDown(end, { pointerId: 1, clientX: 300 });
    // No pointerup: the gesture is aborted by the platform. Without the abort handlers
    // the controller would stay `interacting` and every later commit would no-op.
    fireEvent.lostPointerCapture(end, { pointerId: 1 });
    fireEvent.pointerCancel(end, { pointerId: 1 });
    expect(onEdgeDrag.mock.calls).toEqual([
      ["z", "end", 3, "start"],
      ["z", "end", null, "end"],
    ]);
  });
});

describe("ZoomLane — Cursor activity marks (features/video-editor-timeline)", () => {
  const renderMarks = (props: Partial<React.ComponentProps<typeof ZoomLane>>) =>
    render(
      <ZoomLane
        layout={layout}
        segments={[]}
        selectedId={null}
        onSelect={vi.fn()}
        onEdgeDrag={vi.fn()}
        {...props}
      />,
    );
  const marksOf = (container: HTMLElement): HTMLElement[] => [
    ...container.querySelectorAll<HTMLElement>("[data-activity-mark]"),
  ];

  it("places clicks on the timeline and hides clicks in deleted footage", () => {
    const { container } = renderMarks({
      marks: [
        { kind: "click", t: 1.5 },
        { kind: "click", t: 7 },
        { kind: "click", t: 12 },
      ],
      showMarks: true,
    });
    const clicks = marksOf(container).filter((m) => m.dataset.activityMark === "click");
    expect(clicks.map((c) => c.style.left)).toEqual(["10%", `${(7 / 15) * 100}%`]);
  });

  it("splits a dwell across a cut and sizes it by strength", () => {
    const { container } = renderMarks({
      marks: [{ kind: "dwell", start: 4, end: 11, strength: 1 }],
      showMarks: true,
    });
    const bars = marksOf(container);
    expect(bars).toHaveLength(2);
    expect(bars.every((b) => b.dataset.activityMark === "dwell" && b.style.height === "8px")).toBe(
      true,
    );
  });

  it("draws nothing while showMarks is off, and by default", () => {
    const marks = [{ kind: "click" as const, t: 1.5 }];
    expect(marksOf(renderMarks({ marks, showMarks: false }).container)).toHaveLength(0);
    expect(marksOf(renderMarks({ marks }).container)).toHaveLength(0);
  });

  it("keeps the marks out of the way of the zoom blocks (they never take a click)", () => {
    const { container } = renderMarks({
      segments: [zoom({ id: "z1", start: 1, end: 3 })],
      marks: [{ kind: "click", t: 2 }],
      showMarks: true,
    });
    const layer = container.querySelector<HTMLElement>("[data-activity-marks]");
    expect(layer).not.toBeNull();
    expect(layer?.getAttribute("aria-hidden")).toBe("true");
    // jsdom does no hit-testing: the layer ignores the pointer through its stylesheet rule.
    const css = readFileSync(resolve(__dirname, "zoom-lane.module.css"), "utf8");
    expect(css.match(/\n\.marks\s*\{[^}]*\}/)?.[0]).toMatch(/pointer-events:\s*none/);
    // The blocks are still the lane's buttons.
    expect(container.querySelectorAll("[data-zoom-id]").length).toBeGreaterThan(0);
  });
});

describe("ZoomLane — ramp shoulders", () => {
  const rampWidth = (container: HTMLElement, edge: "in" | "out"): number =>
    parseFloat(container.querySelector<HTMLElement>(`[data-ramp="${edge}"]`)?.style.width ?? "");

  const renderLane = (segment: ZoomSegment) =>
    render(
      <ZoomLane
        layout={layout}
        segments={[segment]}
        selectedId={null}
        onSelect={vi.fn()}
        onEdgeDrag={vi.fn()}
      />,
    );

  it("sizes each shoulder as the ramp's share of the block", () => {
    const segment = zoom({ start: 0, end: 4, preset: "smooth" });
    const { container } = renderLane(segment);
    // Smooth ramps in over 1.05 s and out over 0.8 s; both fit inside the 4 s block unscaled.
    expect(rampWidth(container, "in")).toBeCloseTo((1.05 / 4) * 100);
    expect(rampWidth(container, "out")).toBeCloseTo((0.8 / 4) * 100);
  });

  it("changing the preset changes the shoulders", () => {
    const base = zoom({ start: 0, end: 4 });
    const quick = renderLane({ ...base, preset: "quick" });
    const quickIn = rampWidth(quick.container, "in");
    quick.unmount();
    const cinematic = renderLane({ ...base, preset: "cinematic" });
    expect(rampWidth(cinematic.container, "in")).not.toBe(quickIn);
  });

  it("a zoom split by a cut keeps the ramp-in on its first piece and the ramp-out on its last", () => {
    const { container } = renderLane(zoom({ start: 3, end: 12 }));
    const [first, last] = container.querySelectorAll('[data-zoom-id="z"]');
    expect(first.querySelector('[data-ramp="in"]')).not.toBeNull();
    expect(first.querySelector('[data-ramp="out"]')).toBeNull();
    expect(last.querySelector('[data-ramp="in"]')).toBeNull();
    expect(last.querySelector('[data-ramp="out"]')).not.toBeNull();
  });
});
