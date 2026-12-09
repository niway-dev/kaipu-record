import type { Display } from "electron";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { displayRectToWindowLocal, type WindowOriginOffset } from "@shared/capture-geometry";
import { IPC_CHANNELS } from "@shared/types/ipc";
import { CAPTURE_MODES, type CaptureRect } from "@shared/types/screenshot-capture";
import { FakeMacOSPanel, type PanelDisplay } from "../recording/test-utils/fake-macos-panel";

/**
 * The overlays on a panel that applies AppKit's frame rules (menu-bar constraint, locked
 * size), where `capture-overlay-windows.test.ts` uses a window that obeys every `setBounds`.
 * Each case reads the pixels the overlay renderer would paint with its own projection.
 */

vi.mock("electron", async () => {
  const { FakeMacOSPanel: Panel } = await import("../recording/test-utils/fake-macos-panel");
  return {
    BrowserWindow: Panel,
    ipcMain: { on: vi.fn() },
    screen: {
      on: vi.fn(),
      getCursorScreenPoint: () => ({ x: 2000, y: 100 }),
      getPrimaryDisplay: () => ({ id: 1 }),
    },
  };
});
vi.mock("@electron-toolkit/utils", () => ({ is: { dev: false } }));

const { CaptureOverlayWindows } = await import("./capture-overlay-windows");

function display(id: number, x: number, width: number, height: number, bar: number, scale: number) {
  const bounds = { x, y: 0, width, height };
  return {
    id,
    bounds,
    workArea: { ...bounds, y: bar, height: height - bar },
    scaleFactor: scale,
  } as Display;
}

const MACBOOK = display(1, 0, 1512, 982, 38, 2);
const EXTERNAL_1X = display(2, 1512, 2560, 1440, 25, 1);
const EXTERNAL_2X = display(2, 1512, 2560, 1440, 25, 2);
const AREA: CaptureRect = { x: 100, y: 80, width: 640, height: 360 };

const panel = (): FakeMacOSPanel => FakeMacOSPanel.created.at(-1)!;

const lastState = (window: FakeMacOSPanel) =>
  window.webContents.send.mock.calls
    .filter(([channel]) => channel === IPC_CHANNELS.screenshotOverlayState)
    .map(([, state]) => state as { windowOffset?: WindowOriginOffset })
    .at(-1)!;

/** What the overlay's frame box paints, as the screen sees it. */
function painted(window: FakeMacOSPanel, rect: CaptureRect) {
  const offset = lastState(window).windowOffset ?? { x: 0, y: 0 };
  const local = displayRectToWindowLocal(rect, offset);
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

function desktopOf(...displays: Display[]): PanelDisplay[] {
  return displays.map(({ bounds, workArea }) => ({ bounds, workArea }));
}

function open(target: Display) {
  const overlays = new CaptureOverlayWindows({ platform: "darwin", enabledModes: CAPTURE_MODES });
  void overlays.pick("frame", [target]);
  return overlays;
}

beforeEach(() => {
  FakeMacOSPanel.created.length = 0;
  FakeMacOSPanel.desktop = desktopOf(MACBOOK, EXTERNAL_2X);
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe.each([
  ["notched MacBook", MACBOOK],
  ["external 27in at scale 1", EXTERNAL_1X],
  ["external 27in at scale 2", EXTERNAL_2X],
])("the overlay over the %s", (_name, target) => {
  it("covers the display from the moment it is made, although it starts below the menu bar", () => {
    open(target);

    expect(panel().getBounds()).toEqual(target.bounds);
  });

  it("is on the display after it is shown, so the frame box needs no offset", () => {
    open(target);

    panel().paint();

    expect(panel().getBounds()).toEqual(target.bounds);
    expect(lastState(panel())).not.toHaveProperty("windowOffset");
    expect(painted(panel(), AREA)).toMatchObject({
      screenX: target.bounds.x + AREA.x,
      screenY: target.bounds.y + AREA.y,
      height: AREA.height,
      insideWindow: true,
    });
  });

  it("gives the frame box the exact offset when AppKit clamps the window under the menu bar", () => {
    open(target);
    // The OS put the panel back at a level below the menu bar.
    panel().level = "floating";

    panel().paint();

    const bar = target.workArea.y - target.bounds.y;
    expect(lastState(panel()).windowOffset).toEqual({ x: 0, y: bar });
    expect(painted(panel(), AREA)).toMatchObject({
      screenX: target.bounds.x + AREA.x,
      screenY: target.bounds.y + AREA.y,
      height: AREA.height,
      insideWindow: true,
    });
  });

  it("takes its display back when a Space switch left it moved and resized", () => {
    open(target);
    panel().osSetBounds({ x: target.bounds.x + 40, y: 90, width: 800, height: 600 });

    panel().paint();

    expect(panel().getBounds()).toEqual(target.bounds);
    expect(lastState(panel())).not.toHaveProperty("windowOffset");
  });
});
