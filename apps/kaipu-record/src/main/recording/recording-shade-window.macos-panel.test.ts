import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { displayRectToWindowLocal, type WindowOriginOffset } from "@shared/capture-geometry";
import type { CaptureRect } from "@shared/types/screenshot-capture";
import { FakeMacOSPanel, type PanelDisplay, type PanelRect } from "./test-utils/fake-macos-panel";

/**
 * The shade on a panel that applies AppKit's frame rules (menu-bar constraint, locked size,
 * Space switches), where `recording-shade-window.test.ts` uses a window that obeys every
 * `setBounds`. Each case reads the pixels the renderer would paint with its own projection.
 */

const screenState: { primary: unknown; all: unknown[] } = { primary: null, all: [] };

vi.mock("electron", async () => {
  const { FakeMacOSPanel: Panel } = await import("./test-utils/fake-macos-panel");
  return {
    BrowserWindow: Panel,
    screen: {
      getPrimaryDisplay: () => screenState.primary,
      getAllDisplays: () => screenState.all,
    },
  };
});
vi.mock("@electron-toolkit/utils", () => ({ is: { dev: false } }));

const { RecordingShadeWindow } = await import("./recording-shade-window");

const MACBOOK = { id: 1, bounds: { x: 0, y: 0, width: 1512, height: 982 }, scaleFactor: 2 };
const EXTERNAL_2X = {
  id: 4,
  bounds: { x: 1512, y: 0, width: 2560, height: 1440 },
  scaleFactor: 2,
};
const EXTERNAL_1X = { ...EXTERNAL_2X, scaleFactor: 1 };
const MENU_BAR = { [MACBOOK.id]: 38, [EXTERNAL_2X.id]: 25 } as Record<number, number>;
const AREA: CaptureRect = { x: 100, y: 80, width: 640, height: 360 };

type Display = typeof MACBOOK;

function desktopWith(): PanelDisplay[] {
  return [MACBOOK, EXTERNAL_2X].map(({ id, bounds }) => ({
    bounds,
    workArea: {
      ...bounds,
      y: bounds.y + MENU_BAR[id]!,
      height: bounds.height - MENU_BAR[id]!,
    },
  }));
}

const realPlatform = process.platform;
const setPlatform = (value: string): void => {
  Object.defineProperty(process, "platform", { value, configurable: true });
};

const panel = (): FakeMacOSPanel => FakeMacOSPanel.created.at(-1)!;
const views = (
  window: FakeMacOSPanel,
): Array<{ rect: CaptureRect | null; windowOffset: WindowOriginOffset }> =>
  window.webContents.send.mock.calls.map((call) => call[1]);

/** What the renderer paints, as the screen sees it. */
function painted(window: FakeMacOSPanel, display: Display) {
  const view = views(window).at(-1)!;
  const rect = view.rect ?? {
    x: 0,
    y: 0,
    width: display.bounds.width,
    height: display.bounds.height,
  };
  const local = displayRectToWindowLocal(rect, view.windowOffset);
  const frame = window.getBounds();
  return {
    screenX: frame.x + local.x,
    screenY: frame.y + local.y,
    height: local.height,
    insideWindow:
      local.y >= 0 &&
      local.x >= 0 &&
      local.y + local.height <= frame.height &&
      local.x + local.width <= frame.width,
  };
}

function showOn(
  display: Display,
  rect: CaptureRect | null,
  level?: "floating",
): RecordingShadeWindowType {
  const shade = new RecordingShadeWindow();
  screenState.primary = display;
  shade.prewarm();
  const window = panel();
  // The OS can put a panel back at a level below the menu bar; the shade must cope.
  if (level) window.level = level;
  window.paint();
  shade.show(display, rect);
  return shade;
}
type RecordingShadeWindowType = InstanceType<typeof RecordingShadeWindow>;

const MACBOOK_WORK: PanelRect = { x: 0, y: 38, width: 1512, height: 944 };
const MACBOOK_FULL_SCREEN_SPACE: PanelRect = MACBOOK.bounds;

beforeEach(() => {
  setPlatform("darwin");
  vi.useFakeTimers();
  vi.setSystemTime(0);
  FakeMacOSPanel.created.length = 0;
  FakeMacOSPanel.desktop = desktopWith();
  screenState.primary = MACBOOK;
  screenState.all = [MACBOOK, EXTERNAL_2X];
});
afterEach(() => {
  setPlatform(realPlatform);
  vi.useRealTimers();
});

describe.each([
  ["notched MacBook", MACBOOK],
  ["external 27in at scale 1", EXTERNAL_1X],
  ["external 27in at scale 2", EXTERNAL_2X],
])("the shade over the %s", (_name, display) => {
  it("sits at the display origin and paints the area on its exact pixels", () => {
    showOn(display, AREA);

    expect(panel().getBounds()).toEqual(display.bounds);
    expect(painted(panel(), display)).toMatchObject({
      screenX: display.bounds.x + AREA.x,
      screenY: display.bounds.y + AREA.y,
      height: AREA.height,
      insideWindow: true,
    });
  });

  it("paints the whole display from its first row", () => {
    showOn(display, null);

    expect(painted(panel(), display)).toMatchObject({
      screenY: display.bounds.y,
      height: display.bounds.height,
      insideWindow: true,
    });
  });

  it("paints the same pixels when AppKit clamps the window under the menu bar", () => {
    showOn(display, AREA, "floating");

    const barHeight = MENU_BAR[display.id]!;
    expect(panel().getBounds().y).toBe(display.bounds.y + barHeight);
    expect(views(panel()).at(-1)!.windowOffset).toEqual({ x: 0, y: barHeight });
    expect(painted(panel(), display)).toMatchObject({
      screenX: display.bounds.x + AREA.x,
      screenY: display.bounds.y + AREA.y,
      height: AREA.height,
      insideWindow: true,
    });
  });
});

describe("the shade across Control + Left/Right", () => {
  it("follows a full-screen Space to a regular one and back, with no drift", () => {
    FakeMacOSPanel.desktop[0]!.workArea = MACBOOK_FULL_SCREEN_SPACE;
    showOn(MACBOOK, AREA, "floating");
    expect(panel().getBounds()).toEqual(MACBOOK.bounds);

    panel().simulateSpaceSwitch(MACBOOK_WORK);
    expect(views(panel()).at(-1)!.windowOffset).toEqual({ x: 0, y: 38 });
    expect(painted(panel(), MACBOOK)).toMatchObject({ screenY: AREA.y, height: AREA.height });

    vi.advanceTimersByTime(1_500);
    panel().simulateSpaceSwitch(MACBOOK_FULL_SCREEN_SPACE);
    expect(panel().getBounds()).toEqual(MACBOOK.bounds);
    expect(views(panel()).at(-1)!.windowOffset).toEqual({ x: 0, y: 0 });
    expect(painted(panel(), MACBOOK)).toMatchObject({ screenY: AREA.y, height: AREA.height });
  });

  it("puts a window the OS moved back on its display and measures what it settled on", () => {
    showOn(MACBOOK, AREA);

    panel().osSetBounds({ x: 0, y: 12, width: 1512, height: 970 });

    expect(panel().getBounds()).toEqual(MACBOOK.bounds);
    expect(views(panel()).at(-1)!.windowOffset).toEqual({ x: 0, y: 0 });
  });

  it("does not resend an offset that did not change", () => {
    showOn(MACBOOK, AREA);
    const sentBefore = views(panel()).length;

    panel().osSetBounds(MACBOOK.bounds);

    expect(views(panel())).toHaveLength(sentBefore);
  });
});

describe("the shade when the OS keeps clamping it", () => {
  it("tries once, keeps the measured offset and stops, however many events follow", () => {
    showOn(MACBOOK, AREA, "floating");
    const callsAfterShow = panel().setBounds.mock.calls.length;

    for (let i = 0; i < 100; i++) panel().simulateSpaceSwitch(MACBOOK_WORK);

    expect(panel().setBounds.mock.calls.length - callsAfterShow).toBe(1);
    expect(views(panel()).at(-1)!.windowOffset).toEqual({ x: 0, y: 38 });
    expect(painted(panel(), MACBOOK)).toMatchObject({ screenY: AREA.y, height: AREA.height });
  });

  it("does not recurse when every setBounds raises moved and resized at once", () => {
    showOn(MACBOOK, AREA, "floating");
    panel().emitOnSetBounds = true;
    const callsAfterShow = panel().setBounds.mock.calls.length;

    expect(() => panel().simulateSpaceSwitch(MACBOOK_WORK)).not.toThrow();

    expect(panel().setBounds.mock.calls.length - callsAfterShow).toBe(1);
  });

  it("does not chase a clamp that lands on a later tick", () => {
    showOn(MACBOOK, AREA, "floating");
    panel().deferClamp = true;
    const callsAfterShow = panel().setBounds.mock.calls.length;

    for (let i = 0; i < 100; i++) {
      panel().osSetBounds({ x: 0, y: 38, width: 1512, height: 944 });
      panel().settle();
    }

    expect(panel().setBounds.mock.calls.length - callsAfterShow).toBeLessThanOrEqual(2);
  });

  it("caps the restores per second when the OS alternates between two frames", () => {
    showOn(MACBOOK, AREA);
    const callsAfterShow = panel().setBounds.mock.calls.length;

    for (let i = 0; i < 100; i++) {
      panel().osSetBounds({ x: 0, y: i % 2 === 0 ? 10 : 20, width: 1512, height: 960 });
    }
    expect(panel().setBounds.mock.calls.length - callsAfterShow).toBeLessThanOrEqual(2);

    vi.advanceTimersByTime(1_100);
    panel().osSetBounds({ x: 0, y: 30, width: 1512, height: 950 });
    expect(panel().setBounds.mock.calls.length - callsAfterShow).toBeLessThanOrEqual(3);
  });
});

describe("the shade's geometry listeners", () => {
  it("are attached once per window and removed when the app quits", () => {
    const shade = showOn(MACBOOK, AREA);
    const window = panel();
    expect(window.listenerCount("moved")).toBe(1);
    expect(window.listenerCount("resized")).toBe(1);

    shade.destroy();

    expect(window.listenerCount("moved")).toBe(0);
    expect(window.listenerCount("resized")).toBe(0);
  });

  it("are removed when the window is replaced", () => {
    const shade = new RecordingShadeWindow();
    shade.prewarm();
    const first = panel();
    first.paint();
    screenState.all = [{ ...MACBOOK, scaleFactor: 1 }, EXTERNAL_2X];

    shade.onDisplaysChanged();

    expect(first.isDestroyed()).toBe(true);
    expect(first.listenerCount("moved")).toBe(0);
    expect(first.listenerCount("resized")).toBe(0);
    expect(panel()).not.toBe(first);
    expect(panel().listenerCount("moved")).toBe(1);
  });

  it("ignore the OS while the shade is hidden", () => {
    const shade = showOn(MACBOOK, AREA);
    shade.hide();
    const window = panel();
    const callsBefore = window.setBounds.mock.calls.length;
    const sentBefore = views(window).length;

    window.osSetBounds({ x: 0, y: 12, width: 1512, height: 970 });

    expect(window.setBounds.mock.calls.length).toBe(callsBefore);
    expect(views(window)).toHaveLength(sentBefore);
  });
});
