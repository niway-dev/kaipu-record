/**
 * Render-count guard (NIW2-662): dragging an inspector slider must not re-render the
 * timeline lanes that do not depend on the value being dragged.
 *
 * Each lane module is mocked with a counting wrapper that is itself `memo`: it re-renders
 * under exactly the shallow prop comparison the real memoised lane uses, so a count is "this
 * lane really rendered again". (Measured with a plain, non-memo wrapper before the change,
 * the count was the number of parent renders: 63 per lane for 60 moves.) The recording is SYNTHETIC: a one-hour cursor track and ~100 saved zooms,
 * big enough that a wasted lane render is measurable.
 */
import { memo } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { serializeCursorTrack, type CursorClick, type CursorTrack } from "@shared/cursor-track";
import { setHeaderActionsElement } from "@renderer/features/workspaces/header-slot";
import { VideoEditorLoader, type VideoEditorSource } from "./video-editor-page";

const renders = vi.hoisted(() => ({}) as Record<string, number>);
/** Records one render of the lane `name`; the counting wrappers below call it on every render. */
function count(name: string): void {
  renders[name] = (renders[name] ?? 0) + 1;
}

vi.mock("@renderer/features/video-editor/export/use-video-export", () => ({
  useVideoExport: () => ({
    status: "idle",
    fraction: 0,
    error: null,
    start: vi.fn(),
    cancel: vi.fn(),
  }),
}));
vi.mock("@renderer/features/video-editor/use-source-thumbnails", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@renderer/features/video-editor/use-source-thumbnails")
  >()),
  useSourceThumbnails: () => [],
  useCompanionThumbnails: () => ({ thumbnails: [], covered: null }),
}));

// The cursor-activity marks draw inside the Zooms lane (NIW2-665); their layer is its own
// memoised module, so "activity" keeps counting the same thing it did as a lane.
vi.mock("@renderer/features/video-editor/components/activity-marks", async (importOriginal) => {
  const mod =
    await importOriginal<
      typeof import("@renderer/features/video-editor/components/activity-marks")
    >();
  const Orig = mod.ActivityMarks;
  return {
    ...mod,
    ActivityMarks: memo((props: React.ComponentProps<typeof Orig>) => {
      count("activity");
      return <Orig {...props} />;
    }),
  };
});
vi.mock("@renderer/features/video-editor/components/zoom-lane", async (importOriginal) => {
  const mod =
    await importOriginal<typeof import("@renderer/features/video-editor/components/zoom-lane")>();
  const Orig = mod.ZoomLane;
  return {
    ...mod,
    ZoomLane: memo((props: React.ComponentProps<typeof Orig>) => {
      count("zoom");
      return <Orig {...props} />;
    }),
  };
});
vi.mock("@renderer/features/video-editor/components/audio-lane", async (importOriginal) => {
  const mod =
    await importOriginal<typeof import("@renderer/features/video-editor/components/audio-lane")>();
  const Orig = mod.AudioLane;
  return {
    ...mod,
    AudioLane: memo((props: React.ComponentProps<typeof Orig>) => {
      count("audio");
      return <Orig {...props} />;
    }),
  };
});
vi.mock("@renderer/features/video-editor/components/privacy-lane", async (importOriginal) => {
  const mod =
    await importOriginal<
      typeof import("@renderer/features/video-editor/components/privacy-lane")
    >();
  const Orig = mod.PrivacyLane;
  return {
    ...mod,
    PrivacyLane: memo((props: React.ComponentProps<typeof Orig>) => {
      count("privacy");
      return <Orig {...props} />;
    }),
  };
});
vi.mock("@renderer/features/video-editor/components/timeline-strip", async (importOriginal) => {
  const mod =
    await importOriginal<
      typeof import("@renderer/features/video-editor/components/timeline-strip")
    >();
  const Orig = mod.TimelineStrip;
  return {
    ...mod,
    TimelineStrip: memo((props: React.ComponentProps<typeof Orig>) => {
      count("strip");
      return <Orig {...props} />;
    }),
  };
});

const DURATION = 3600;
const SOURCE: VideoEditorSource = {
  id: "rec-big",
  assetId: "asset-big",
  title: "One hour",
  durationSeconds: DURATION,
};

/** SYNTHETIC one-hour track: 20 samples/s; every 2 s the pointer rests 1 s, then glides to the
 *  next spot (so each cycle yields a dwell), with one click per cycle. */
function buildTrack(): CursorTrack {
  const cycles = DURATION / 2;
  const spot = (k: number): { x: number; y: number } => ({
    x: 0.1 + 0.8 * ((k * 0.618033) % 1),
    y: 0.1 + 0.8 * ((k * 0.414213) % 1),
  });
  const t: number[] = [];
  const x: number[] = [];
  const y: number[] = [];
  const clicks: CursorClick[] = [];
  for (let k = 0; k < cycles; k++) {
    const a = spot(k);
    const b = spot(k + 1);
    for (let s = 0; s < 40; s++) {
      t.push(k * 2000 + s * 50);
      const f = s < 20 ? 0 : (s - 19) / 20;
      x.push(a.x + (b.x - a.x) * f);
      y.push(a.y + (b.y - a.y) * f);
    }
    clicks.push({ t: k * 2000 + 500, x: a.x, y: a.y, button: 0 });
  }
  return {
    version: 1,
    display: { id: "1", width: 1920, height: 1080, scaleFactor: 1 },
    anchor: "exact",
    clicksAvailable: true,
    t,
    x,
    y,
    clicks,
  };
}

/** SYNTHETIC saved session: 128 non-overlapping manual zooms (the owner's 54-minute take has
 *  ~121-128), 5 s long every 28 s. */
function buildSession(): string {
  return JSON.stringify({
    version: 1,
    scene: {
      items: [{ id: "clip-a", kind: "clip", sourceStart: 0, sourceEnd: DURATION }],
      overlays: [],
      zoomSegments: Array.from({ length: 128 }, (_, i) => ({
        id: `zoom-${i + 1}`,
        start: 10 + i * 28,
        end: 15 + i * 28,
        scale: 2,
        mode: "fixed",
        anchor: { x: 0.5, y: 0.5 },
        smoothing: 50,
        origin: "manual",
        trigger: null,
      })),
      redactions: [],
      zoomSensitivity: 50,
      audioMuted: false,
      mutedRanges: [],
    },
  });
}

let headerActions: HTMLElement;
const originalLoadSession = window.electronAPI.loadVideoEditSession;
const originalLoadTrack = window.electronAPI.loadCursorTrack;
const originalAcquire = window.electronAPI.acquireEditorSession;
const originalFlagOverrides = window.electronAPI.flagOverrides;
beforeEach(() => {
  // The test setup reports macOS, where zoom-filmstrip is on and would start a real Worker that
  // jsdom does not have. These counts are about the lanes, not the filmstrip: pin it off.
  (window.electronAPI as unknown as { flagOverrides: unknown }).flagOverrides = {
    "zoom-filmstrip": false,
  };
  window.electronAPI.acquireEditorSession = async () => SOURCE.id;
  const track = serializeCursorTrack(buildTrack());
  const session = buildSession();
  window.electronAPI.loadCursorTrack = async () => track;
  window.electronAPI.loadVideoEditSession = vi.fn(async () => ({
    sessionJson: session,
    assets: [],
  }));
  headerActions = document.createElement("div");
  document.body.appendChild(headerActions);
  setHeaderActionsElement(headerActions);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  setHeaderActionsElement(null);
  headerActions.remove();
  window.electronAPI.loadVideoEditSession = originalLoadSession;
  window.electronAPI.loadCursorTrack = originalLoadTrack;
  window.electronAPI.acquireEditorSession = originalAcquire;
  (window.electronAPI as unknown as { flagOverrides: unknown }).flagOverrides =
    originalFlagOverrides;
});

describe("VideoEditorPage — render counts during a slider drag", () => {
  it("a Level drag re-renders only what depends on the zoom", async () => {
    const router = createMemoryRouter(
      [{ path: "/", element: <VideoEditorLoader source={SOURCE} /> }],
      { initialEntries: ["/"] },
    );
    render(<RouterProvider router={router} />);
    await waitFor(() => expect(document.querySelector("footer")).not.toBeNull(), {
      timeout: 20_000,
    });
    const footer = document.querySelector("footer")!;
    await waitFor(
      () => {
        expect(footer.querySelectorAll("[data-activity-marks] span").length).toBeGreaterThan(1000);
      },
      { timeout: 20_000 },
    );
    expect(footer.querySelectorAll("[data-zoom-id]").length).toBeGreaterThanOrEqual(90);

    fireEvent.click(footer.querySelector<HTMLButtonElement>('button[aria-label="Zoom 1"]')!);
    await screen.findByRole("heading", { name: "Zoom 1" });
    const slider = screen.getByRole("slider", { name: "Level" });

    // One animation frame per pointer move, as in a real drag: the slider hands the scene one
    // live update per frame, so a frame has to pass after each move.
    const queued: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => queued.push(cb));
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    // Only the slider's frame runs: it is queued first, by the change handler itself. Frames the
    // page queues while re-rendering (camera path rebuild, playback loop) are dropped, so the
    // measurement is the lanes' render cost and not a one-hour camera simulation per move.
    const nextFrame = (): void => {
      const [sliderFrame] = queued.splice(0);
      act(() => sliderFrame?.(0));
    };

    for (const key of Object.keys(renders)) renders[key] = 0;
    const moves = 60;
    const start = performance.now();
    fireEvent.pointerDown(slider);
    for (let i = 0; i < moves; i++) {
      const value = (1 + (3 * (i + 1)) / moves).toFixed(2);
      queued.length = 0; // frames left over from the previous move's re-render
      fireEvent.change(slider, { target: { value } });
      nextFrame();
    }
    fireEvent.pointerUp(slider);
    const ms = performance.now() - start;
    // Evidence line for PR reports; run with `--disableConsoleIntercept` and RENDER_COUNT=1.
    if (process.env.RENDER_COUNT)
      console.info(
        `[render-count] activity=${renders["activity"] ?? 0} zoom=${renders["zoom"] ?? 0} ` +
          `audio=${renders["audio"] ?? 0} privacy=${renders["privacy"] ?? 0} ` +
          `strip=${renders["strip"] ?? 0} moves=${moves} ms=${ms.toFixed(0)}`,
      );
    // The lanes that do not depend on the zoom being dragged must not render at all.
    expect(renders["activity"] ?? 0).toBe(0);
    expect(renders["audio"] ?? 0).toBe(0);
    expect(renders["privacy"] ?? 0).toBe(0);
    // The zoom lane shows the dragged segment, so it renders once per live update (one per
    // frame); the +3 allows the gesture's own begin/end state changes. The strip hosts that
    // lane's element, so it re-renders alongside it, at the same bound; its own children are
    // memoised or cheap (ruler ticks are memoised on the duration).
    expect(renders["zoom"] ?? 0).toBeGreaterThan(0);
    expect(renders["zoom"] ?? 0).toBeLessThanOrEqual(moves + 3);
    expect(renders["strip"] ?? 0).toBeLessThanOrEqual(moves + 3);
    // The drag itself still behaves: the last value wins and the whole drag is one undo step.
    expect(slider).toHaveValue("4");
    fireEvent.keyDown(window, { key: "z", metaKey: true });
    await waitFor(() => expect(screen.getByRole("slider", { name: "Level" })).not.toHaveValue("4"));
  }, 120_000);

  it("a Sensitivity drag previews only the summary and rebuilds the zooms once, on release", async () => {
    const router = createMemoryRouter(
      [{ path: "/", element: <VideoEditorLoader source={SOURCE} /> }],
      { initialEntries: ["/"] },
    );
    render(<RouterProvider router={router} />);
    await waitFor(() => expect(document.querySelector("footer")).not.toBeNull(), {
      timeout: 20_000,
    });
    const footer = document.querySelector("footer")!;
    await waitFor(
      () => {
        expect(footer.querySelectorAll("[data-activity-marks] span").length).toBeGreaterThan(1000);
      },
      { timeout: 20_000 },
    );
    const slider = screen.getByRole("slider", { name: "Sensitivity" });
    const summary = (): string => document.querySelector("p[class*=summary]")?.textContent ?? "";
    const before = summary();

    const queued: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => queued.push(cb));
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    const nextFrame = (): void => {
      const [sliderFrame] = queued.splice(0);
      act(() => sliderFrame?.(0));
    };

    for (const key of Object.keys(renders)) renders[key] = 0;
    const moves = 60;
    const start = performance.now();
    fireEvent.pointerDown(slider);
    for (let i = 0; i < moves; i++) {
      queued.length = 0;
      fireEvent.change(slider, {
        target: { value: String(10 + Math.round((60 * (i + 1)) / moves)) },
      });
      nextFrame();
    }
    const dragMs = performance.now() - start;
    const duringDrag = { zoom: renders["zoom"] ?? 0, strip: renders["strip"] ?? 0 };
    // The throttled preview settles on the last value while the pointer is still down.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 200));
    });
    const summaryDuringDrag = summary();
    const releaseStart = performance.now();
    fireEvent.pointerUp(slider);
    const releaseMs = performance.now() - releaseStart;
    if (process.env.RENDER_COUNT)
      console.info(
        `[render-count] sensitivity drag: zoom=${duringDrag.zoom} strip=${duringDrag.strip} ` +
          `moves=${moves} dragMs=${dragMs.toFixed(0)} releaseMs=${releaseMs.toFixed(0)} ` +
          `zoomAfterRelease=${renders["zoom"] ?? 0}`,
      );
    // While the pointer is down the scene is untouched: no lane re-renders at all.
    expect(duringDrag.zoom).toBe(0);
    expect(duringDrag.strip).toBe(0);
    expect(renders["activity"] ?? 0).toBe(0);
    // The slider shows the last value.
    expect(slider).toHaveValue("70");
    // What the drag previewed is exactly what the release applied.
    expect(summaryDuringDrag).toBe(summary());
    expect(before).not.toBe("");
    // Release applies the new detection once (at least one zoom render, far below one per move).
    expect(renders["zoom"] ?? 0).toBeGreaterThan(0);
    expect(renders["zoom"] ?? 0).toBeLessThanOrEqual(3);
    // The whole drag is one undo step.
    fireEvent.keyDown(window, { key: "z", metaKey: true });
    await waitFor(() =>
      expect(screen.getByRole("slider", { name: "Sensitivity" })).not.toHaveValue("70"),
    );
  }, 120_000);

  it("a zoom edge drag re-renders the zoom lane once per frame, however many pointer moves land in it", async () => {
    const router = createMemoryRouter(
      [{ path: "/", element: <VideoEditorLoader source={SOURCE} /> }],
      { initialEntries: ["/"] },
    );
    render(<RouterProvider router={router} />);
    await waitFor(() => expect(document.querySelector("footer")).not.toBeNull(), {
      timeout: 20_000,
    });
    const footer = document.querySelector("footer")!;
    await waitFor(
      () => {
        expect(footer.querySelectorAll("[data-activity-marks] span").length).toBeGreaterThan(1000);
      },
      { timeout: 20_000 },
    );
    expect(footer.querySelectorAll("[data-zoom-id]").length).toBeGreaterThanOrEqual(120);

    // The strip converts a pointer x to time from these live rects; jsdom has no layout.
    const rect = (left: number, width: number): DOMRect =>
      ({
        left,
        right: left + width,
        width,
        top: 0,
        bottom: 20,
        height: 20,
        x: left,
        y: 0,
        toJSON: () => ({}),
      }) as DOMRect;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      function (this: HTMLElement) {
        const id = this.dataset.testid;
        if (id === "timeline-scroller") return rect(0, 120 + 3600);
        if (id === "lane-corner") return rect(0, 120);
        return rect(0, 0);
      },
    );

    fireEvent.click(footer.querySelector<HTMLButtonElement>('button[aria-label="Zoom 1"]')!);
    await screen.findByRole("heading", { name: "Zoom 1" });
    const endHandle = (): HTMLElement =>
      footer.querySelector<HTMLElement>('[data-zoom-handle="end"]')!;
    const leftBefore = endHandle().style.left;

    // A real drag delivers several pointer moves per frame (a 240 Hz mouse on a 60 Hz screen).
    // Only the edge drag's own frame runs after each batch: it is queued first, by the first
    // move. Frames the page queues while re-rendering (camera path, playback loop) are dropped,
    // so the measurement is the lane renders and not a one-hour camera simulation per frame.
    const queued: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => queued.push(cb));
    vi.stubGlobal("cancelAnimationFrame", vi.fn());

    for (const key of Object.keys(renders)) renders[key] = 0;
    const frames = 30;
    const movesPerFrame = 4;
    const start = performance.now();
    fireEvent.pointerDown(endHandle(), { pointerId: 1, clientX: 120 + 5 });
    for (let f = 0; f < frames; f++) {
      queued.length = 0;
      for (let m = 0; m < movesPerFrame; m++) {
        const x = 120 + 5 + (f * movesPerFrame + m + 1) * 0.5;
        fireEvent.pointerMove(endHandle(), { pointerId: 1, clientX: x });
      }
      const [edgeFrame] = queued.splice(0);
      act(() => edgeFrame?.(0));
    }
    fireEvent.pointerUp(endHandle(), { pointerId: 1 });
    const ms = performance.now() - start;
    if (process.env.RENDER_COUNT)
      console.info(
        `[render-count] zoom edge drag: zoom=${renders["zoom"] ?? 0} strip=${renders["strip"] ?? 0} ` +
          `activity=${renders["activity"] ?? 0} frames=${frames} moves=${frames * movesPerFrame} ms=${ms.toFixed(0)}`,
      );
    // The lanes that do not show the dragged zoom stay put.
    expect(renders["audio"] ?? 0).toBe(0);
    expect(renders["privacy"] ?? 0).toBe(0);
    // One lane render per frame, not per pointer move (+3: the gesture's own state changes).
    expect(renders["zoom"] ?? 0).toBeGreaterThan(0);
    expect(renders["zoom"] ?? 0).toBeLessThanOrEqual(frames + 3);
    expect(renders["strip"] ?? 0).toBeLessThanOrEqual(frames + 3);
    // The drag itself still works: the edge followed the pointer, and the whole drag is one
    // undo step.
    expect(endHandle().style.left).not.toBe(leftBefore);
    fireEvent.keyDown(window, { key: "z", metaKey: true });
    await waitFor(() => expect(endHandle().style.left).toBe(leftBefore));
  }, 120_000);
});
