import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Bounds = { x: number; y: number; width: number; height: number };
const created: FakeWindow[] = [];

class FakeWindow {
  private readyToShow: (() => void) | null = null;
  private closed: (() => void) | null = null;
  private destroyed = false;
  /** The order of everything that touched the window, to pin "reset before show". */
  log: string[] = [];
  setAlwaysOnTop = vi.fn();
  setVisibleOnAllWorkspaces = vi.fn();
  setContentProtection = vi.fn();
  setIgnoreMouseEvents = vi.fn();
  osOffset = { x: 0, y: 0 };
  private bounds: { x: number; y: number; width: number; height: number };
  refuseResize = false;
  setResizable = vi.fn((resizable: boolean) => this.log.push(`resizable ${resizable}`));
  setBounds = vi.fn((bounds: { x: number; y: number; width: number; height: number }) => {
    this.bounds = this.refuseResize
      ? { ...bounds, width: this.bounds.width, height: this.bounds.height }
      : bounds;
    this.log.push(`bounds ${JSON.stringify(bounds)}`);
  });
  getBounds = () => ({
    ...this.bounds,
    x: this.bounds.x + this.osOffset.x,
    y: this.bounds.y + this.osOffset.y,
    height: this.bounds.height - this.osOffset.y,
  });
  showInactive = vi.fn(() => this.log.push("show"));
  hide = vi.fn(() => this.log.push("hide"));
  destroy = vi.fn(() => {
    this.destroyed = true;
    this.closed?.();
  });
  loadURL = vi.fn(async () => {});
  loadFile = vi.fn(async () => {});
  isDestroyed = () => this.destroyed;
  once = vi.fn((event: string, callback: () => void) => {
    if (event === "ready-to-show") this.readyToShow = callback;
  });
  on = vi.fn((event: string, callback: () => void) => {
    if (event === "closed") this.closed = callback;
  });
  removeListener = vi.fn();
  webContents = {
    send: vi.fn((_channel: string, view: unknown) => this.log.push(`send ${JSON.stringify(view)}`)),
  };
  constructor(public options: Record<string, unknown>) {
    this.bounds = {
      x: Number(options["x"]),
      y: Number(options["y"]),
      width: Number(options["width"]),
      height: Number(options["height"]),
    };
    created.push(this);
  }
  paint(): void {
    this.readyToShow?.();
  }
}

const screenState: {
  primary: { id: number; bounds: Bounds; scaleFactor?: number };
  all: { id: number; bounds: Bounds; scaleFactor?: number }[];
} = { primary: { id: 1, bounds: { x: 0, y: 0, width: 1512, height: 982 } }, all: [] };

vi.mock("electron", () => ({
  BrowserWindow: FakeWindow,
  screen: {
    getPrimaryDisplay: () => screenState.primary,
    getAllDisplays: () => screenState.all,
  },
}));
vi.mock("@electron-toolkit/utils", () => ({ is: { dev: false } }));

const { RecordingShadeWindow } = await import("./recording-shade-window");
const { beginRecordTiming, endRecordTiming } = await import("./record-timing");

const DISPLAY = { id: 2, bounds: { x: 1512, y: 0, width: 1512, height: 982 } };
const OTHER = { id: 3, bounds: { x: 0, y: 982, width: 1920, height: 1080 } };
const AREA = { x: 100, y: 50, width: 640, height: 360 };
const COUNTDOWN = { phase: "countdown", value: 3 } as const;

const NO_OFFSET = { x: 0, y: 0 };
const IDLE = { phase: "idle", rect: null, windowOffset: NO_OFFSET };
const sent = (window: FakeWindow) =>
  window.webContents.send.mock.calls.map((call) => call[1] as Record<string, unknown>);

beforeEach(() => {
  created.length = 0;
  screenState.primary = { id: 1, bounds: { x: 0, y: 0, width: 1512, height: 982 } };
  screenState.all = [];
});

describe("the recording shade: preloaded and reused", () => {
  it("prewarm loads one hidden window, idle, and shows nothing", () => {
    const shade = new RecordingShadeWindow();
    shade.prewarm();
    shade.prewarm();

    expect(created).toHaveLength(1);
    created[0]!.paint();
    expect(created[0]!.showInactive).not.toHaveBeenCalled();
    expect(created[0]!.options.show).toBe(false);
    // Hidden windows keep running: a throttled one would answer the first show late.
    expect(created[0]!.options.webPreferences).toMatchObject({ backgroundThrottling: false });
    expect(created[0]!.setContentProtection).toHaveBeenCalledWith(true);
    expect(created[0]!.setIgnoreMouseEvents).toHaveBeenCalledWith(true);
  });

  it("the loaded query carries no region or phase: those travel as state", () => {
    const shade = new RecordingShadeWindow();
    shade.show(DISPLAY, AREA, undefined, COUNTDOWN);
    const loaded = JSON.stringify([
      created[0]!.loadURL.mock.calls,
      created[0]!.loadFile.mock.calls,
    ]);
    expect(loaded).toContain("window=recording-shade");
    expect(loaded).not.toContain("rect=");
    expect(loaded).not.toContain("phase=");
  });

  it("shows a painted spare at once, with no new window and no new load", () => {
    const shade = new RecordingShadeWindow();
    shade.prewarm();
    created[0]!.paint();
    const onShown = vi.fn();

    shade.show(DISPLAY, AREA, onShown, COUNTDOWN);

    expect(created).toHaveLength(1);
    expect(created[0]!.loadFile).toHaveBeenCalledTimes(1);
    expect(created[0]!.showInactive).toHaveBeenCalledTimes(1);
    expect(onShown).toHaveBeenCalledTimes(1);
    expect(sent(created[0]!).at(-1)).toEqual({ ...COUNTDOWN, rect: AREA, windowOffset: NO_OFFSET });
    expect(created[0]!.setBounds).toHaveBeenCalledWith(DISPLAY.bounds);
  });

  it("a spare still loading shows when it paints, with the latest state", () => {
    const shade = new RecordingShadeWindow();
    shade.prewarm();
    const onShown = vi.fn();
    shade.show(DISPLAY, AREA, onShown, COUNTDOWN);
    expect(created[0]!.showInactive).not.toHaveBeenCalled();
    shade.update({ phase: "countdown", value: 2 });

    created[0]!.paint();

    expect(created[0]!.showInactive).toHaveBeenCalledTimes(1);
    expect(onShown).toHaveBeenCalledTimes(1);
    expect(sent(created[0]!).at(-1)).toEqual({
      phase: "countdown",
      value: 2,
      rect: AREA,
      windowOffset: NO_OFFSET,
    });
  });

  it("a countdown shade becomes the recording shade in place when the region is the same", () => {
    const shade = new RecordingShadeWindow();
    shade.show(DISPLAY, AREA, undefined, COUNTDOWN);
    created[0]!.paint();
    shade.show(DISPLAY, AREA);

    expect(created).toHaveLength(1);
    expect(created[0]!.showInactive).toHaveBeenCalledTimes(1);
    expect(sent(created[0]!).at(-1)).toEqual({
      phase: "recording",
      rect: AREA,
      windowOffset: NO_OFFSET,
    });
  });

  it("hide keeps the window and resets it while it is off screen", () => {
    const shade = new RecordingShadeWindow();
    shade.show(DISPLAY, AREA, undefined, COUNTDOWN);
    created[0]!.paint();

    shade.hide();

    expect(created[0]!.destroy).not.toHaveBeenCalled();
    expect(created[0]!.hide).toHaveBeenCalledTimes(1);
    expect(sent(created[0]!).at(-1)).toEqual(IDLE);
    // Hidden first, then neutral: the window never paints the neutral state on screen.
    const log = created[0]!.log;
    expect(log.lastIndexOf("hide")).toBeLessThan(log.lastIndexOf(`send ${JSON.stringify(IDLE)}`));
  });

  it("a reused shade never shows the previous take's state", () => {
    const shade = new RecordingShadeWindow();
    shade.show(DISPLAY, AREA, undefined, { phase: "recording" });
    created[0]!.paint();
    shade.hide();

    shade.show(OTHER, null, undefined, COUNTDOWN);

    expect(created).toHaveLength(1);
    const log = created[0]!.log;
    const before = log.slice(0, log.lastIndexOf("show"));
    // Moved to its display and told the new state before it is put back on screen.
    expect(before.at(-1)).toBe(
      `send ${JSON.stringify({ ...COUNTDOWN, rect: null, windowOffset: NO_OFFSET })}`,
    );
    expect(before).toContain(`bounds ${JSON.stringify(OTHER.bounds)}`);
  });

  it("show then hide before the page painted never shows it afterwards", () => {
    const shade = new RecordingShadeWindow();
    shade.prewarm();
    shade.show(DISPLAY, AREA, undefined, COUNTDOWN);
    shade.hide();

    created[0]!.paint();

    expect(created[0]!.showInactive).not.toHaveBeenCalled();
  });

  it("a different region while shown replaces what is painted without a new window", () => {
    const shade = new RecordingShadeWindow();
    shade.show(DISPLAY, AREA, undefined, COUNTDOWN);
    created[0]!.paint();
    shade.show(DISPLAY, { x: 0, y: 0, width: 800, height: 600 });

    expect(created).toHaveLength(1);
    expect(sent(created[0]!).at(-1)).toEqual({
      phase: "recording",
      rect: { x: 0, y: 0, width: 800, height: 600 },
      windowOffset: NO_OFFSET,
    });
  });

  it("loads a new window when its page is gone (crash, closed)", () => {
    const shade = new RecordingShadeWindow();
    shade.prewarm();
    created[0]!.destroy();

    shade.show(DISPLAY, AREA, undefined, COUNTDOWN);

    expect(created).toHaveLength(2);
  });

  describe("[record-timing] marks", () => {
    let info: ReturnType<typeof vi.spyOn>;
    beforeEach(() => {
      info = vi.spyOn(console, "info").mockImplementation(() => {});
      beginRecordTiming("start clicked");
    });
    afterEach(() => {
      endRecordTiming("done");
      info.mockRestore();
    });
    const lines = () => info.mock.calls.map((call) => String(call[0]));

    it("says a painted spare was reused", () => {
      const shade = new RecordingShadeWindow();
      shade.prewarm();
      created[0]!.paint();
      shade.show(DISPLAY, AREA, undefined, COUNTDOWN);
      expect(lines().some((line) => line.includes("countdown shade reused"))).toBe(true);
    });

    it("says it loaded one when none was ready", () => {
      new RecordingShadeWindow().show(DISPLAY, AREA, undefined, COUNTDOWN);
      expect(lines().some((line) => line.includes("countdown shade loaded fresh"))).toBe(true);
    });
  });
});

describe("the recording shade: where the OS put the window", () => {
  it("sends the measured offset when the OS pushes the window below the menu bar", () => {
    const shade = new RecordingShadeWindow();
    shade.prewarm();
    created[0]!.osOffset = { x: 0, y: 38 };
    created[0]!.paint();

    shade.show(DISPLAY, AREA, undefined, COUNTDOWN);

    expect(sent(created[0]!).at(-1)).toEqual({
      ...COUNTDOWN,
      rect: AREA,
      windowOffset: { x: 0, y: 38 },
    });
  });

  it("is relative to the display origin, whatever its place in the desktop", () => {
    const shade = new RecordingShadeWindow();
    shade.prewarm();
    created[0]!.osOffset = { x: 0, y: 25 };
    created[0]!.paint();

    shade.show(OTHER, null);

    expect(sent(created[0]!).at(-1)).toMatchObject({ windowOffset: { x: 0, y: 25 } });
  });

  it("measures again after the window is put on screen and resends when it moved", () => {
    const shade = new RecordingShadeWindow();
    shade.prewarm();
    created[0]!.paint();
    created[0]!.showInactive.mockImplementation(() => {
      created[0]!.osOffset = { x: 0, y: 38 };
      return created[0]!.log.push("show");
    });

    shade.show(DISPLAY, AREA, undefined, COUNTDOWN);

    const views = sent(created[0]!);
    expect(views.at(-2)).toMatchObject({ windowOffset: NO_OFFSET });
    expect(views.at(-1)).toMatchObject({ windowOffset: { x: 0, y: 38 } });
  });

  it("does not resend when the window stayed where it was measured", () => {
    const shade = new RecordingShadeWindow();
    shade.prewarm();
    created[0]!.paint();
    const before = created[0]!.webContents.send.mock.calls.length;

    shade.show(DISPLAY, AREA, undefined, COUNTDOWN);

    expect(created[0]!.webContents.send.mock.calls.length - before).toBe(1);
  });

  it("goes back to no offset when hidden", () => {
    const shade = new RecordingShadeWindow();
    shade.prewarm();
    created[0]!.osOffset = { x: 0, y: 38 };
    created[0]!.paint();
    shade.show(DISPLAY, AREA);

    shade.hide();

    expect(sent(created[0]!).at(-1)).toEqual(IDLE);
  });
});

describe("the recording shade on quit", () => {
  it("destroy() drops the window outright and prewarm() creates no other", () => {
    const shade = new RecordingShadeWindow();
    shade.prewarm();
    const [window] = created;

    shade.destroy();

    expect(window!.destroy).toHaveBeenCalledTimes(1);
    shade.prewarm();
    expect(created).toHaveLength(1);
  });

  it("a show() after destroy() creates nothing and still answers its onShown callback", () => {
    const shade = new RecordingShadeWindow();
    shade.destroy();
    const onShown = vi.fn();

    shade.show(DISPLAY, AREA, onShown, COUNTDOWN);

    expect(created).toHaveLength(0);
    expect(onShown).toHaveBeenCalledTimes(1);
  });
});

describe("the recording shade: across displays", () => {
  const realPlatform = process.platform;
  const setPlatform = (value: string): void => {
    Object.defineProperty(process, "platform", { value, configurable: true });
  };
  const MACBOOK = { id: 1, bounds: { x: 0, y: 0, width: 1512, height: 982 }, scaleFactor: 2 };
  const EXTERNAL_2X = {
    id: 4,
    bounds: { x: 1512, y: 0, width: 2560, height: 1440 },
    scaleFactor: 2,
  };
  const EXTERNAL_1X = { ...EXTERNAL_2X, scaleFactor: 1 };

  beforeEach(() => {
    setPlatform("darwin");
    screenState.primary = MACBOOK;
    screenState.all = [MACBOOK, EXTERNAL_2X];
  });
  afterEach(() => setPlatform(realPlatform));

  it("reuses the window on the same display and unlocks the size only around setBounds", () => {
    const shade = new RecordingShadeWindow();
    shade.prewarm();
    created[0]!.paint();
    const before = created[0]!.log.length;

    shade.show(MACBOOK, AREA, undefined, COUNTDOWN);

    expect(created).toHaveLength(1);
    expect(created[0]!.destroy).not.toHaveBeenCalled();
    expect(created[0]!.log.slice(before, before + 3)).toEqual([
      "resizable true",
      `bounds ${JSON.stringify(MACBOOK.bounds)}`,
      "resizable false",
    ]);
  });

  it("does not touch the resizable flag off macOS", () => {
    setPlatform("win32");
    const shade = new RecordingShadeWindow();
    shade.prewarm();
    created[0]!.paint();

    shade.show(MACBOOK, AREA, undefined, COUNTDOWN);

    expect(created[0]!.setResizable).not.toHaveBeenCalled();
    expect(created[0]!.setBounds).toHaveBeenCalledWith(MACBOOK.bounds);
  });

  it("resizes the same window onto a display of the same scale", () => {
    const shade = new RecordingShadeWindow();
    shade.prewarm();
    created[0]!.paint();

    shade.show(EXTERNAL_2X, null);

    expect(created).toHaveLength(1);
    expect(created[0]!.getBounds()).toEqual(EXTERNAL_2X.bounds);
    expect(created[0]!.showInactive).toHaveBeenCalledTimes(1);
  });

  it("recreates the window on the target display when the OS kept the old size", () => {
    const shade = new RecordingShadeWindow();
    shade.prewarm();
    created[0]!.paint();
    created[0]!.refuseResize = true;

    shade.show(EXTERNAL_2X, null);

    expect(created).toHaveLength(2);
    expect(created[0]!.destroy).toHaveBeenCalledTimes(1);
    expect(created[1]!.options).toMatchObject({ x: 1512, y: 0, width: 2560, height: 1440 });
    created[1]!.paint();
    expect(created[1]!.showInactive).toHaveBeenCalledTimes(1);
    expect(created[0]!.showInactive).not.toHaveBeenCalled();
  });

  it("accepts a width that is 2 px short, within the tolerance", () => {
    const shade = new RecordingShadeWindow();
    shade.prewarm();
    created[0]!.paint();
    const fake = created[0]!;
    const real = fake.getBounds;
    fake.getBounds = () => ({ ...real(), width: real().width - 2 });

    shade.show(EXTERNAL_2X, null);

    expect(created).toHaveLength(1);
  });

  it("still recreates the window when the width is off by more than the tolerance", () => {
    const shade = new RecordingShadeWindow();
    shade.prewarm();
    created[0]!.paint();
    const fake = created[0]!;
    const real = fake.getBounds;
    fake.getBounds = () => ({ ...real(), width: real().width - 3 });

    shade.show(EXTERNAL_2X, null);

    expect(created).toHaveLength(2);
  });

  it("accepts a height the OS clamped below the menu bar", () => {
    const shade = new RecordingShadeWindow();
    shade.prewarm();
    created[0]!.paint();
    created[0]!.osOffset = { x: 0, y: 38 };

    shade.show(EXTERNAL_2X, null);

    expect(created).toHaveLength(1);
  });

  it("recreates the window when the target display has another scale factor", () => {
    const shade = new RecordingShadeWindow();
    shade.prewarm();
    created[0]!.paint();

    shade.show(EXTERNAL_1X, null);

    expect(created).toHaveLength(2);
    expect(created[0]!.destroy).toHaveBeenCalledTimes(1);
    expect(created[0]!.setBounds).toHaveBeenCalledTimes(1);
    expect(created[1]!.options).toMatchObject({ width: 2560, height: 1440 });
    created[1]!.paint();
    expect(created[1]!.showInactive).toHaveBeenCalledTimes(1);
  });

  it("tracks the scale factor of the display it moved to", () => {
    const shade = new RecordingShadeWindow();
    shade.prewarm();
    created[0]!.paint();
    shade.show(EXTERNAL_2X, null);
    shade.hide();

    shade.show(EXTERNAL_2X, null);
    expect(created).toHaveLength(1);

    shade.hide();
    shade.show(EXTERNAL_1X, null);
    expect(created).toHaveLength(2);
  });

  describe("when the display metrics change", () => {
    it("drops an idle window whose display changed and prewarms on the primary", () => {
      const shade = new RecordingShadeWindow();
      shade.prewarm();
      created[0]!.paint();
      const resized = { ...MACBOOK, bounds: { x: 0, y: 0, width: 1728, height: 1117 } };
      screenState.primary = resized;
      screenState.all = [resized, EXTERNAL_2X];

      shade.onDisplaysChanged();

      expect(created).toHaveLength(2);
      expect(created[0]!.destroy).toHaveBeenCalledTimes(1);
      expect(created[1]!.options).toMatchObject({ width: 1728, height: 1117 });
    });

    it("drops an idle window whose scale factor changed", () => {
      const shade = new RecordingShadeWindow();
      shade.prewarm();
      const rescaled = { ...MACBOOK, scaleFactor: 1 };
      screenState.primary = rescaled;
      screenState.all = [rescaled, EXTERNAL_2X];

      shade.onDisplaysChanged();

      expect(created).toHaveLength(2);
    });

    it("drops an idle window whose display was unplugged", () => {
      const shade = new RecordingShadeWindow();
      shade.prewarm();
      created[0]!.paint();
      shade.show(EXTERNAL_2X, null);
      shade.hide();
      screenState.all = [MACBOOK];

      shade.onDisplaysChanged();

      expect(created).toHaveLength(2);
      expect(created[0]!.destroy).toHaveBeenCalledTimes(1);
      expect(created[1]!.options).toMatchObject({ width: 1512, height: 982 });
    });

    it("keeps an idle window whose display is unchanged", () => {
      const shade = new RecordingShadeWindow();
      shade.prewarm();

      shade.onDisplaysChanged();

      expect(created).toHaveLength(1);
      expect(created[0]!.destroy).not.toHaveBeenCalled();
    });

    it("realigns a visible shade on the new bounds and resends the offset", () => {
      const shade = new RecordingShadeWindow();
      shade.prewarm();
      created[0]!.paint();
      shade.show(EXTERNAL_2X, AREA, undefined, COUNTDOWN);
      const resized = { ...EXTERNAL_2X, bounds: { x: 1512, y: 0, width: 1920, height: 1080 } };
      screenState.all = [MACBOOK, resized];
      created[0]!.osOffset = { x: 0, y: 25 };

      shade.onDisplaysChanged();

      expect(created).toHaveLength(1);
      expect(created[0]!.destroy).not.toHaveBeenCalled();
      expect(created[0]!.getBounds()).toMatchObject({ width: 1920, height: 1055 });
      expect(sent(created[0]!).at(-1)).toEqual({
        ...COUNTDOWN,
        rect: AREA,
        windowOffset: { x: 0, y: 25 },
      });
    });

    it("makes a visible shade again when its display changed scale", () => {
      const shade = new RecordingShadeWindow();
      shade.prewarm();
      created[0]!.paint();
      shade.show(EXTERNAL_2X, AREA, undefined, COUNTDOWN);
      screenState.all = [MACBOOK, EXTERNAL_1X];

      shade.onDisplaysChanged();

      expect(created).toHaveLength(2);
      expect(created[0]!.destroy).toHaveBeenCalledTimes(1);
      created[1]!.paint();
      expect(created[1]!.showInactive).toHaveBeenCalledTimes(1);
      expect(sent(created[1]!).at(-1)).toMatchObject({ ...COUNTDOWN, rect: AREA });
    });

    it("tells the caller again when a display change puts the visible shade back up", () => {
      const shade = new RecordingShadeWindow();
      shade.prewarm();
      created[0]!.paint();
      const onShown = vi.fn();
      shade.show(EXTERNAL_2X, AREA, onShown, COUNTDOWN);
      const resized = { ...EXTERNAL_2X, bounds: { x: 1512, y: 0, width: 1920, height: 1080 } };
      screenState.all = [MACBOOK, resized];

      shade.onDisplaysChanged();

      expect(onShown).toHaveBeenCalledTimes(2);
    });

    it("makes a visible shade again when the OS kept its old size", () => {
      const shade = new RecordingShadeWindow();
      shade.prewarm();
      created[0]!.paint();
      shade.show(EXTERNAL_2X, AREA, undefined, COUNTDOWN);
      const resized = { ...EXTERNAL_2X, bounds: { x: 1512, y: 0, width: 1920, height: 1080 } };
      screenState.all = [MACBOOK, resized];
      created[0]!.refuseResize = true;

      shade.onDisplaysChanged();

      expect(created).toHaveLength(2);
      expect(created[0]!.destroy).toHaveBeenCalledTimes(1);
      expect(created[1]!.options).toMatchObject({ width: 1920, height: 1080 });
    });

    it("does nothing after quit", () => {
      const shade = new RecordingShadeWindow();
      shade.prewarm();
      shade.destroy();

      shade.onDisplaysChanged();

      expect(created).toHaveLength(1);
    });
  });
});

describe("the recording shade: Space membership", () => {
  const realPlatform = process.platform;
  const setPlatform = (value: string): void => {
    Object.defineProperty(process, "platform", { value, configurable: true });
  };
  const JOIN = { visibleOnFullScreen: true, skipTransformProcessType: true };
  const LEAVE = { visibleOnFullScreen: false, skipTransformProcessType: true };

  beforeEach(() => setPlatform("darwin"));
  afterEach(() => setPlatform(realPlatform));

  it("a prewarmed shade has not joined any Space yet", () => {
    new RecordingShadeWindow().prewarm();

    expect(created[0]!.setVisibleOnAllWorkspaces).not.toHaveBeenCalled();
  });

  it("joins all Spaces and full-screen Spaces before it is put on screen", () => {
    const shade = new RecordingShadeWindow();
    shade.prewarm();
    created[0]!.paint();

    shade.show(DISPLAY, AREA);

    const window = created[0]!;
    expect(window.setVisibleOnAllWorkspaces).toHaveBeenCalledWith(true, JOIN);
    const joinedAt = window.setVisibleOnAllWorkspaces.mock.invocationCallOrder[0]!;
    expect(joinedAt).toBeLessThan(window.showInactive.mock.invocationCallOrder[0]!);
  });

  it("joins for a window that was still loading when it was asked to show", () => {
    const shade = new RecordingShadeWindow();

    shade.show(DISPLAY, AREA);

    expect(created[0]!.setVisibleOnAllWorkspaces).toHaveBeenCalledWith(true, JOIN);
  });

  it("leaves every Space after it is hidden", () => {
    const shade = new RecordingShadeWindow();
    shade.prewarm();
    created[0]!.paint();
    shade.show(DISPLAY, AREA);

    shade.hide();

    const window = created[0]!;
    expect(window.setVisibleOnAllWorkspaces).toHaveBeenLastCalledWith(false, LEAVE);
    const leftAt = window.setVisibleOnAllWorkspaces.mock.invocationCallOrder.at(-1)!;
    expect(leftAt).toBeGreaterThan(window.hide.mock.invocationCallOrder[0]!);
  });

  it("joins again on the next take of the same window", () => {
    const shade = new RecordingShadeWindow();
    shade.prewarm();
    created[0]!.paint();
    shade.show(DISPLAY, AREA);
    shade.hide();

    shade.show(DISPLAY, AREA);

    expect(created[0]!.setVisibleOnAllWorkspaces).toHaveBeenCalledTimes(3);
    expect(created[0]!.setVisibleOnAllWorkspaces).toHaveBeenLastCalledWith(true, JOIN);
  });

  // The floating-window rule: desktop/overlay-and-shade-windows.
  it("joins the window made again when the first one did not fit the display", () => {
    const shade = new RecordingShadeWindow();
    shade.prewarm();
    created[0]!.paint();
    created[0]!.refuseResize = true;

    shade.show(OTHER, AREA);

    expect(created).toHaveLength(2);
    expect(created[1]!.setVisibleOnAllWorkspaces).toHaveBeenCalledWith(true, JOIN);
    for (const window of created) {
      for (const call of window.setVisibleOnAllWorkspaces.mock.calls) {
        expect(call[1]).toMatchObject({ skipTransformProcessType: true });
      }
    }
  });

  it("does not touch Space membership off macOS", () => {
    setPlatform("win32");
    const shade = new RecordingShadeWindow();
    shade.prewarm();
    created[0]!.paint();
    shade.show(DISPLAY, AREA);
    shade.hide();

    expect(created[0]!.setVisibleOnAllWorkspaces).not.toHaveBeenCalled();
  });
});
