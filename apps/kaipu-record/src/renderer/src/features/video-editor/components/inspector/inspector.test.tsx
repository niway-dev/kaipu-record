import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TrackItem } from "../../scene";
import { toLayout } from "../../timeline";
import type { ZoomEditing } from "../../zoom/use-zoom-editing";
import type { ZoomSegment } from "../../zoom/zoom-model";
import { DetectionPanel } from "./detection-panel";
import { ZoomInspector } from "./zoom-inspector";

const layout = toLayout([{ id: "a", kind: "clip", sourceStart: 0, sourceEnd: 20 }] as TrackItem[]);

const SEGMENT: ZoomSegment = {
  id: "z1",
  start: 10.2,
  end: 16,
  scale: 2.1,
  mode: "follow",
  anchor: null,
  smoothing: 70,
  origin: "auto",
  trigger: "click",
};

function zooms(partial: Partial<ZoomEditing> = {}): ZoomEditing {
  return {
    visibleZooms: [SEGMENT],
    totalZooms: 1,
    coverage: 0.59,
    addAtPlayhead: vi.fn(),
    remove: vi.fn(),
    clearAll: vi.fn(),
    commitPatch: vi.fn(),
    begin: vi.fn(),
    livePatch: vi.fn(),
    end: vi.fn(),
    edgeDrag: vi.fn(),
    liveLock: vi.fn(),
    sensitivityPreview: vi.fn(() => ({ count: 7, coverage: 0.2 })),
    sensitivityCommit: vi.fn(),
    reanalyse: vi.fn(),
    canDetect: true,
    ...partial,
  };
}

describe("DetectionPanel", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  it("shows the summary and re-analyses", () => {
    const z = zooms();
    render(<DetectionPanel zooms={z} sensitivity={55} clicksAvailable />);
    expect(screen.getByText("1 zoom · 59% of clip")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Re-analyse/ }));
    expect(z.reanalyse).toHaveBeenCalled();
  });
  it("Clear zooms removes every zoom through one clearAll call", () => {
    const z = zooms();
    render(<DetectionPanel zooms={z} sensitivity={55} clicksAvailable />);
    fireEvent.click(screen.getByRole("button", { name: "Clear zooms" }));
    expect(z.clearAll).toHaveBeenCalledTimes(1);
  });
  it("Clear zooms is disabled when the scene has no zooms", () => {
    render(
      <DetectionPanel
        zooms={zooms({ visibleZooms: [], totalZooms: 0 })}
        sensitivity={55}
        clicksAvailable
      />,
    );
    expect(screen.getByRole("button", { name: "Clear zooms" })).toBeDisabled();
  });
  it("Clear zooms stays enabled when every zoom sits in cut-away footage", () => {
    const z = zooms({ visibleZooms: [], totalZooms: 2 });
    render(<DetectionPanel zooms={z} sensitivity={55} clicksAvailable />);
    const button = screen.getByRole("button", { name: "Clear zooms" });
    expect(button).toBeEnabled();
    fireEvent.click(button);
    expect(z.clearAll).toHaveBeenCalledTimes(1);
  });
  it("Clear zooms is offered when the recording has no cursor track", () => {
    const z = zooms({ canDetect: false });
    render(<DetectionPanel zooms={z} sensitivity={55} clicksAvailable />);
    fireEvent.click(screen.getByRole("button", { name: "Clear zooms" }));
    expect(z.clearAll).toHaveBeenCalledTimes(1);
  });
  it("a Sensitivity drag only previews the summary and applies once on release", () => {
    vi.useFakeTimers();
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) =>
      setTimeout(() => cb(0), 0),
    );
    vi.stubGlobal("cancelAnimationFrame", (id: number) => clearTimeout(id));
    const z = zooms();
    render(<DetectionPanel zooms={z} sensitivity={55} clicksAvailable />);
    const slider = screen.getByRole("slider");
    fireEvent.pointerDown(slider);
    fireEvent.change(slider, { target: { value: "70" } });
    act(() => {
      vi.advanceTimersByTime(20);
    });
    expect(z.sensitivityPreview).toHaveBeenCalledWith(70);
    expect(screen.getByText("7 zooms · 20% of clip")).toBeInTheDocument();
    // A move inside the throttle interval is not dropped: the trailing preview shows it
    // even though the pointer stays down.
    fireEvent.change(slider, { target: { value: "80" } });
    act(() => {
      vi.advanceTimersByTime(20);
    });
    expect(z.sensitivityPreview).toHaveBeenCalledTimes(1);
    act(() => {
      vi.advanceTimersByTime(150);
    });
    expect(z.sensitivityPreview).toHaveBeenLastCalledWith(80);
    expect(z.sensitivityPreview).toHaveBeenCalledTimes(2);
    expect(z.sensitivityCommit).not.toHaveBeenCalled();
    fireEvent.pointerUp(slider);
    expect(z.sensitivityCommit).toHaveBeenCalledTimes(1);
    expect(z.sensitivityCommit).toHaveBeenCalledWith(80);
    expect(screen.getByText("1 zoom · 59% of clip")).toBeInTheDocument();
  });
  it("explains the missing cursor data instead of showing dead controls", () => {
    render(
      <DetectionPanel
        zooms={zooms({ canDetect: false })}
        sensitivity={55}
        clicksAvailable={false}
      />,
    );
    expect(screen.queryByRole("slider")).toBeNull();
    expect(screen.getByText(/no cursor data/)).toBeInTheDocument();
  });
  it("hints at Accessibility when clicks are unavailable", () => {
    render(<DetectionPanel zooms={zooms()} sensitivity={55} clicksAvailable={false} />);
    expect(screen.getByText(/Accessibility access/)).toBeInTheDocument();
  });
});

type InspectorProps = React.ComponentProps<typeof ZoomInspector>;

function renderInspector(props: Partial<InspectorProps> = {}) {
  const all: InspectorProps = {
    segment: SEGMENT,
    index: 1,
    layout,
    zooms: zooms(),
    sourceHeight: 1080,
    anchorNow: () => ({ x: 0.5, y: 0.5 }),
    framing: false,
    onFramingChange: vi.fn(),
    onRemoved: vi.fn(),
    ...props,
  };
  return { ...render(<ZoomInspector {...all} />), props: all };
}

describe("ZoomInspector", () => {
  it("renders header, badge, range and the Level slider without a Smoothness slider", () => {
    renderInspector({ index: 2 });
    expect(screen.getByRole("heading", { name: "Zoom 2" })).toBeInTheDocument();
    expect(screen.getByText("CLICK DETECTED")).toBeInTheDocument();
    expect(screen.getByText("0:10.2 → 0:16.0")).toBeInTheDocument();
    expect(screen.getByRole("slider", { name: "Level" })).toBeInTheDocument();
    expect(screen.queryByRole("slider", { name: "Smoothness" })).toBeNull();
  });
  it("locks at the camera box's current position, not the frame centre", () => {
    const z = zooms();
    renderInspector({ zooms: z, anchorNow: () => ({ x: 0.82, y: 0.31 }) });
    fireEvent.click(screen.getByRole("button", { name: /Lock here/ }));
    expect(z.commitPatch).toHaveBeenCalledWith("z1", {
      mode: "fixed",
      anchor: { x: 0.82, y: 0.31 },
    });
    expect(screen.getByText(/200 ms before each click/)).toBeInTheDocument();
  });
  it("shows the soft-zoom hint when the scale upsamples the source below 720 px", () => {
    // 1080 / 2.1 ≈ 514 px < 720.
    renderInspector();
    expect(screen.getByText(/text may look soft/)).toBeInTheDocument();
  });

  it("omits the soft-zoom hint at a scale that stays sharp", () => {
    // 1080 / 1.2 = 900 px >= 720.
    renderInspector({ segment: { ...SEGMENT, scale: 1.2 } });
    expect(screen.queryByText(/text may look soft/)).toBeNull();
  });

  it("removes and clears the selection", () => {
    const z = zooms();
    const onRemoved = vi.fn();
    renderInspector({ zooms: z, onRemoved });
    fireEvent.click(screen.getByRole("button", { name: /Remove this zoom/ }));
    expect(z.remove).toHaveBeenCalledWith("z1");
    expect(onRemoved).toHaveBeenCalled();
  });

  describe("motion presets", () => {
    const motion = (): HTMLElement => screen.getByRole("group", { name: "Motion" });
    const pressed = (): string[] =>
      within(motion())
        .getAllByRole("button")
        .filter((b) => b.getAttribute("aria-pressed") === "true")
        .map((b) => b.textContent ?? "");

    it("offers Quick, Smooth and Cinematic", () => {
      renderInspector();
      expect(
        within(motion())
          .getAllByRole("button")
          .map((b) => b.textContent),
      ).toEqual(["Quick", "Smooth", "Cinematic"]);
    });
    it("presses the preset a legacy smoothing value resolves to", () => {
      renderInspector({ segment: { ...SEGMENT, smoothing: 10 } });
      expect(pressed()).toEqual(["Quick"]);
    });
    it("presses the stored preset over the legacy smoothing", () => {
      renderInspector({ segment: { ...SEGMENT, smoothing: 10, preset: "cinematic" } });
      expect(pressed()).toEqual(["Cinematic"]);
    });
    it("commits the clicked preset as one patch", () => {
      const z = zooms();
      renderInspector({ zooms: z });
      fireEvent.click(within(motion()).getByRole("button", { name: "Cinematic" }));
      expect(z.commitPatch).toHaveBeenCalledWith("z1", { preset: "cinematic" });
    });
  });

  describe("level chips", () => {
    it("commit the chip's scale", () => {
      const z = zooms();
      renderInspector({ zooms: z });
      fireEvent.click(screen.getByRole("button", { name: "1.8×" }));
      expect(z.commitPatch).toHaveBeenCalledWith("z1", { scale: 1.8 });
    });
  });

  describe("framing", () => {
    it("toggles the framing box from the Adjust framing button", () => {
      const { props } = renderInspector();
      const button = screen.getByRole("button", { name: "Adjust framing" });
      expect(button).toHaveAttribute("aria-pressed", "false");
      fireEvent.click(button);
      expect(props.onFramingChange).toHaveBeenCalledWith(true);
    });
    it("shows the button pressed and turns it off while the box is out", () => {
      const { props } = renderInspector({ framing: true });
      const button = screen.getByRole("button", { name: "Adjust framing" });
      expect(button).toHaveAttribute("aria-pressed", "true");
      fireEvent.click(button);
      expect(props.onFramingChange).toHaveBeenCalledWith(false);
    });

    describe("mini-map", () => {
      const MAP = { left: 100, top: 50, width: 200, height: 100 };
      function mapElement(): HTMLElement {
        const map = screen.getByTestId("zoom-minimap");
        map.getBoundingClientRect = () =>
          ({ ...MAP, right: 300, bottom: 150, x: 100, y: 50 }) as DOMRect;
        map.setPointerCapture = vi.fn();
        return map;
      }
      it("draws the window at the camera's size and position", () => {
        renderInspector({
          segment: { ...SEGMENT, scale: 2 },
          anchorNow: () => ({ x: 0.5, y: 0.5 }),
        });
        const window = screen.getByTestId("zoom-minimap-window");
        expect(window.style.width).toBe("50%");
        expect(window.style.height).toBe("50%");
        expect(window.style.left).toBe("25%");
        expect(window.style.top).toBe("25%");
      });
      it("a right or middle press does not start a drag or lock the zoom", () => {
        const z = zooms();
        renderInspector({ zooms: z, segment: { ...SEGMENT, scale: 2 } });
        const map = mapElement();
        for (const button of [1, 2]) {
          fireEvent.pointerDown(map, { pointerId: 1, button, clientX: 200, clientY: 100 });
          fireEvent.pointerUp(map, { pointerId: 1, button });
        }
        expect(z.begin).not.toHaveBeenCalled();
        expect(z.liveLock).not.toHaveBeenCalled();
        expect(z.end).not.toHaveBeenCalled();
      });
      it("dragging reframes live and ends once, with the window kept inside the frame", () => {
        const z = zooms();
        renderInspector({ zooms: z, segment: { ...SEGMENT, scale: 2 } });
        const map = mapElement();
        fireEvent.pointerDown(map, { pointerId: 1, clientX: 200, clientY: 100 });
        expect(z.begin).toHaveBeenCalledTimes(1);
        expect(z.liveLock).toHaveBeenLastCalledWith("z1", { x: 0.5, y: 0.5 });
        fireEvent.pointerMove(map, { pointerId: 1, clientX: 300, clientY: 50 });
        expect(z.liveLock).toHaveBeenLastCalledWith("z1", { x: 0.75, y: 0.25 });
        expect(z.end).not.toHaveBeenCalled();
        fireEvent.pointerUp(map, { pointerId: 1, clientX: 300, clientY: 50 });
        expect(z.end).toHaveBeenCalledTimes(1);
      });
      it("ends an active drag when the inspector unmounts mid-drag", () => {
        const z = zooms();
        const { unmount } = renderInspector({ zooms: z, segment: { ...SEGMENT, scale: 2 } });
        fireEvent.pointerDown(mapElement(), { pointerId: 1, clientX: 200, clientY: 100 });
        expect(z.end).not.toHaveBeenCalled();
        unmount();
        expect(z.end).toHaveBeenCalledTimes(1);
      });
      it("does not end again on unmount after the drag finished", () => {
        const z = zooms();
        const { unmount } = renderInspector({ zooms: z, segment: { ...SEGMENT, scale: 2 } });
        const map = mapElement();
        fireEvent.pointerDown(map, { pointerId: 1, clientX: 200, clientY: 100 });
        fireEvent.pointerUp(map, { pointerId: 1 });
        unmount();
        expect(z.end).toHaveBeenCalledTimes(1);
      });
      it("ignores pointer moves when no drag started", () => {
        const z = zooms();
        renderInspector({ zooms: z });
        fireEvent.pointerMove(mapElement(), { pointerId: 1, clientX: 150, clientY: 80 });
        expect(z.liveLock).not.toHaveBeenCalled();
      });
    });
  });
});
