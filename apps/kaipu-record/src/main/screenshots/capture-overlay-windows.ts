import { BrowserWindow, ipcMain, screen } from "electron";
import type { BrowserWindowConstructorOptions, Display, Rectangle } from "electron";
import { join } from "path";
import { withFlagOverrides } from "../flag-overrides";
import { is } from "@electron-toolkit/utils";
import { windowOriginOffset, type WindowOriginOffset } from "@shared/capture-geometry";
import { IPC_CHANNELS } from "@shared/types/ipc";
import {
  ENABLED_CAPTURE_MODES,
  isCaptureAction,
  isCaptureMode,
  isRecordAction,
  isRecordingRatio,
  type CaptureAction,
  type CaptureIntent,
  type CaptureMode,
  type CaptureRect,
  type ListedWindow,
  type OverlayState,
  type RecordingRatio,
} from "@shared/types/screenshot-capture";
import {
  NO_WINDOWS_LISTER,
  type OverlayAnswer,
  type OverlayPort,
  type WindowLister,
} from "./overlay-port";
import { markRecordTiming } from "../recording/record-timing";

export type OverlayUi = CaptureMode;

/** How long `hideAll` waits for the renderers' frame acks before capturing anyway. */
export const HIDDEN_ACK_CAP_MS = 250;

/** How long every overlay has to reach `ready-to-show` before the pick is abandoned. */
export const OVERLAY_READY_TIMEOUT_MS = 10_000;

/** How long after a pick ends the next pick's windows start loading (the shot or take goes first). */
export const OVERLAY_WARM_DELAY_MS = 2000;

/** How often a warm-up that found the app busy (a take) tries again. */
export const OVERLAY_WARM_RETRY_MS = 5000;

/** Chromium's `ERR_ABORTED`: a navigation superseded or cancelled, not a failed load. */
const ERR_ABORTED = -3;

/** The slice of Electron's `Input` the Escape handler reads. */
export type OverlayInput = { type: string; key: string };

/** The slice of `BrowserWindow` the overlays use; a fake implements it in tests. */
export interface OverlayWindow {
  readonly webContents: {
    readonly id: number;
    send(channel: string, ...args: unknown[]): void;
    on(event: "render-process-gone" | "unresponsive", listener: () => void): void;
    on(
      event: "did-fail-load",
      listener: (
        event: unknown,
        errorCode: number,
        errorDescription: string,
        validatedURL: string,
        isMainFrame: boolean,
      ) => void,
    ): void;
    on(
      event: "before-input-event",
      listener: (event: { preventDefault(): void }, input: OverlayInput) => void,
    ): void;
  };
  setAlwaysOnTop(flag: boolean, level?: "screen-saver"): void;
  setContentProtection(enable: boolean): void;
  setVisibleOnAllWorkspaces(
    visible: boolean,
    options?: { visibleOnFullScreen?: boolean; skipTransformProcessType?: boolean },
  ): void;
  getBounds(): Rectangle;
  setBounds(bounds: Rectangle): void;
  setResizable?(resizable: boolean): void;
  show(): void;
  showInactive(): void;
  hide(): void;
  focus(): void;
  destroy(): void;
  isDestroyed(): boolean;
  once(event: "ready-to-show", listener: () => void): void;
  on(event: "closed", listener: () => void): void;
}

/**
 * Pre-loading the next pick's windows (spares). Each overlay window is a full renderer, and
 * loading one per display at every pick is most of the wait before the overlay shows. With a
 * warm-up, the windows of the most likely next pick load hidden once a pick ends, and that
 * pick shows them at once.
 */
export interface OverlayWarmup {
  /**
   * What the next pick most likely opens, given the intent of the last one (`null` before the
   * first): `null` when no overlay is worth pre-loading.
   */
  next(
    lastIntent: CaptureIntent | null,
  ): { ui: OverlayUi; intent: CaptureIntent; displays: Display[] } | null;
  /** False while loading windows would compete with something (a take): tried again later. */
  canWarm(): boolean;
}

type SenderEvent = { sender: { id: number } };
type IpcListener = (event: SenderEvent, payload?: unknown) => void;

export interface CaptureOverlayDeps {
  platform: NodeJS.Platform;
  createWindow(options: BrowserWindowConstructorOptions): OverlayWindow;
  /** Load the renderer with `query` (e.g. `?window=capture-overlay&…`). */
  loadRenderer(window: OverlayWindow, query: string): void;
  ipc: {
    on(channel: string, listener: IpcListener): void;
  };
  screen: {
    on(
      event: "display-removed" | "display-added" | "display-metrics-changed",
      listener: (event: unknown, display: Display) => void,
    ): void;
  };
  /** Where the pointer is, so the overlay under it takes keyboard focus (Esc, Enter, 1/2/3). */
  cursorPoint(): { x: number; y: number };
  /** The primary display, the Frame's fallback when no picked display holds the pointer. */
  primaryDisplayId(): number | null;
  /** Watchdog: abandon the pick if the overlays have not all painted within this long. */
  readyTimeoutMs: number;
  /**
   * Window mode's list of on-screen windows, asked once per pick. Production passes the OS
   * lister (`createWindowLister`); the default finds nothing, so tests never spawn a process.
   */
  windowLister: WindowLister;
  /**
   * The modes the user can reach. A mode switch to anything else is ignored and the lister
   * never starts while `window` is missing. Defaults to `ENABLED_CAPTURE_MODES`.
   */
  enabledModes: readonly CaptureMode[];
  /** Keep the next pick's windows loaded hidden (see `OverlayWarmup`); none when absent. */
  warmup: OverlayWarmup | null;
  /**
   * Whether the overlay windows are excluded from screen capture (`capture-while-recording`,
   * NIW2-688): true while a screenshot is taken during a take, so the selection never lands
   * in the video. Read when a window is made and again when a pick shows it, because a spare
   * warmed before the take must still be protected. Defaults to never (today's behaviour).
   */
  protectContent: () => boolean;
  /** The warm-up's delays; tests shorten them. */
  warmDelayMs: number;
  warmRetryMs: number;
  /**
   * The widget's "More settings": main shows the Record settings page. Called after the
   * pick was cancelled and the capture flow's own cancel path ran, so the window it shows
   * is not hidden again by that path.
   */
  openRecordSettings: () => void;
  /** The last-used display and rectangle, per intent. Defaults to remembering nothing. */
  frameMemory: FrameMemory;
}

const electronDeps = (): CaptureOverlayDeps => ({
  platform: process.platform,
  createWindow: (options) => new BrowserWindow(options) as unknown as OverlayWindow,
  loadRenderer: (window, query) => {
    const browserWindow = window as unknown as BrowserWindow;
    if (is.dev && process.env["ELECTRON_RENDERER_URL"]) {
      void browserWindow.loadURL(`${process.env["ELECTRON_RENDERER_URL"]}/${query}`);
    } else {
      void browserWindow.loadFile(join(__dirname, "../renderer/index.html"), { search: query });
    }
  },
  ipc: ipcMain as unknown as CaptureOverlayDeps["ipc"],
  screen: screen as unknown as CaptureOverlayDeps["screen"],
  cursorPoint: () => screen.getCursorScreenPoint(),
  primaryDisplayId: () => screen.getPrimaryDisplay().id,
  readyTimeoutMs: OVERLAY_READY_TIMEOUT_MS,
  windowLister: NO_WINDOWS_LISTER,
  enabledModes: ENABLED_CAPTURE_MODES,
  warmup: null,
  protectContent: () => false,
  warmDelayMs: OVERLAY_WARM_DELAY_MS,
  warmRetryMs: OVERLAY_WARM_RETRY_MS,
  frameMemory: NO_FRAME_MEMORY,
  openRecordSettings: () => {},
});

type OverlayEntry = {
  window: OverlayWindow;
  displayId: number;
  /** The display's bounds: the window's measured origin is taken relative to them. */
  displayBounds: Rectangle;
  /** The display's work area as of the pick the window serves; sent as state, never frozen in its URL. */
  workArea: Rectangle;
  /** Its renderer painted (`ready-to-show`): a spare that did is shown at once by its pick. */
  ready: boolean;
  /** Whether `setContentProtection(true)` is on, so a pick only calls it on a change. */
  protected: boolean;
};

/** Windows loaded hidden for a pick that has not opened yet; `key` is their joined queries. */
type Spares = { key: string; entries: OverlayEntry[] };

/** A rectangle the Frame box settled on, with the display it belongs to. */
type FrameArea = { displayId: number; rect: CaptureRect; ratio?: RecordingRatio };

/**
 * What a pick leaves behind for the next one (NIW2-878): where its frame was, and the last
 * rectangle the user settled on on each display. Written once, when the pick ends (see `FrameMemory`).
 */
export interface FrameMemoryUpdate {
  /** Screenshot (`capture`) or recording (`record`): each keeps its own last selection. */
  intent: "capture" | "record";
  /** The display that held the frame (or the one a Screen answer chose); null when none did. */
  displayId: number | null;
  /** The last rectangle drawn or resized on each display, in this intent; oldest first. */
  areas: FrameArea[];
}

/** Where the last-used display and rectangle live (the settings, in production). */
export interface FrameMemory {
  /** The display the frame was last used on for `intent`, or null when none was. */
  lastDisplay(intent: CaptureIntent): number | null;
  /** Remember `updates` in one write. Called once per pick that closes, never while a frame is dragged. */
  save(updates: FrameMemoryUpdate[]): void;
}

/** Remembers nothing: the frame opens under the pointer, as it did before NIW2-878. */
const NO_FRAME_MEMORY: FrameMemory = { lastDisplay: () => null, save: () => {} };

type PickSession = {
  /** Counts picks; the renderer remounts on a new id, so a reused window starts clean. */
  id: number;
  displays: Display[];
  displayIds: Set<number>;
  /** Set once the window lister has been asked; it is asked at most once per pick. */
  windowsRequested: boolean;
  /** Set until the first answer settles the pick; cleared after, so later answers are ignored. */
  settle: ((answer: OverlayAnswer) => void) | null;
  /** Windows that have reached `ready-to-show` and been shown. */
  shown: number;
  /** Fires `destroyAll` when the overlays never all paint; cleared once they have. */
  watchdog: ReturnType<typeof setTimeout> | null;
  /**
   * What the Frame box reported (drag end, ratio chip), the latest per intent and display,
   * oldest first: saved if the pick closes. A report belongs to the intent showing when it
   * arrived, so a P / V switch never moves a rectangle into the other intent's memory.
   */
  frameReports: (FrameArea & { intent: "capture" | "record" })[];
  /** The overlay is saving the confirmed frame itself; a cancel then writes nothing. */
  confirming: boolean;
};

type HiddenWait = { waiting: Set<number>; done: Promise<void>; finish: () => void };

function contains(bounds: Rectangle, point: { x: number; y: number }): boolean {
  return (
    point.x >= bounds.x &&
    point.x < bounds.x + bounds.width &&
    point.y >= bounds.y &&
    point.y < bounds.y + bounds.height
  );
}

function rectParam({ x, y, width, height }: Rectangle): string {
  return `${x},${y},${width},${height}`;
}

/**
 * The query of a spare: everything that needs a reload (the display, its geometry and scale,
 * the picked set) and nothing a loaded window can be told by message. The mode, the intent and
 * the frame's display reach it as state when its pick opens (`sendState`), so the same spare
 * serves Frame or Screen, record or capture, with the pointer on any display. `spare=1` makes
 * the renderer paint nothing until that first state arrives; `ui=frame` is only a placeholder.
 */
export function overlaySpareQuery(
  display: Display,
  index: number,
  displayIds: readonly number[],
): string {
  return (
    `?window=capture-overlay&display=${display.id}&ui=frame` +
    `&index=${index}&count=${displayIds.length}` +
    `&bounds=${rectParam(display.bounds)}&work=${rectParam(display.workArea)}` +
    `&ids=${displayIds.join(",")}` +
    (display.internal ? "&internal=1" : "") +
    `&scale=${display.scaleFactor}&spare=1`
  );
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function parseAction(value: unknown): CaptureAction | null {
  // An answer without an action is a plain Capture; anything else must be a known action.
  if (value === undefined) return "capture";
  return isCaptureAction(value) ? value : null;
}

function parseRect(value: unknown): Rectangle | null {
  if (!value || typeof value !== "object") return null;
  const { x, y, width, height } = value as Record<string, unknown>;
  if (![x, y, width, height].every(isFiniteNumber)) return null;
  if ((width as number) <= 0 || (height as number) <= 0) return null;
  return { x: x as number, y: y as number, width: width as number, height: height as number };
}

/**
 * Validate a renderer answer: it crosses a process boundary, so its shape is not trusted.
 * Each kind must carry its own mode, because providers capture by `answer.mode`.
 */
function parseAnswer(
  payload: unknown,
  displayIds: Set<number>,
  windows: readonly ListedWindow[] | null,
): OverlayAnswer | null {
  if (!payload || typeof payload !== "object") return null;
  const answer = payload as Record<string, unknown>;
  if (answer.kind === "cancelled") return { kind: "cancelled" };
  if (!isFiniteNumber(answer.displayId) || !displayIds.has(answer.displayId)) return null;
  const action = parseAction(answer.action);
  if (!action) return null;
  const displayId = answer.displayId;
  // The overlay already ran the countdown: kept only as the exact boolean, on a record
  // action. Any other value or action drops it; the answer itself is never refused for it.
  const countdownDone = answer.countdownDone === true && action === "record" ? true : undefined;
  if (answer.kind === "display") {
    if (answer.mode !== undefined && answer.mode !== "screen") return null;
    return countdownDone
      ? { kind: "display", mode: "screen", action, displayId, countdownDone }
      : { kind: "display", mode: "screen", action, displayId };
  }
  if (answer.kind === "window") {
    if (answer.mode !== undefined && answer.mode !== "window") return null;
    if (typeof answer.windowId !== "string" || answer.windowId === "") return null;
    // Only a window the lister put on that display: a stale or forged id is not captured.
    const { windowId } = answer;
    const listed = windows?.find(
      (candidate) => candidate.id === windowId && candidate.displayId === displayId,
    );
    if (!listed) return null;
    // The geometry comes from main's own list, never from the renderer's copy of it.
    return {
      kind: "window",
      mode: "window",
      action,
      displayId,
      windowId,
      rect: { ...listed.rect },
      fullSize: { ...listed.fullSize },
    };
  }
  const rect = parseRect(answer.rect);
  if (!rect) return null;
  if (answer.kind === "rect") {
    if (answer.mode !== undefined && answer.mode !== "frame") return null;
    // A ratio is kept only when it names a chip; anything else reads as unlocked.
    const ratio = isRecordingRatio(answer.ratio) ? answer.ratio : undefined;
    return {
      kind: "rect",
      mode: "frame",
      action,
      displayId,
      rect,
      ...(ratio ? { ratio } : {}),
      ...(countdownDone ? { countdownDone } : {}),
    };
  }
  return null;
}

/**
 * The capture overlay: one frameless, transparent, always-on-top window per display that
 * draws the Frame box, the Window picker or the Screen chooser (the renderer side lives in
 * `features/screenshots/overlay/`). It only ever answers "this rectangle / this window / this display"
 * or "cancelled"; the provider captures the pixels.
 *
 * The provider drives one session: `pick` → answer → `hideAll` → capture → `endPick`.
 * `pick` does not hide or destroy the windows when it settles, so the dim sheet never flashes
 * off and back before the shot; a second `pick` before `endPick` answers `cancelled`
 * without touching the session in progress. `endPick` keeps the windows, hidden, as the next
 * pick's (the same as the warm-up's spares); only a change of displays, language or theme, or
 * a broken window, makes the next pick load new ones.
 *
 * On macOS each overlay is a `panel` at the screen-saver level, so it floats over a
 * full-screen app on the Space the user is on, and it joins every Space only while it is
 * shown (the open-only Space toggle, same as `CapturePanelWindow`): kept on while hidden,
 * that membership leaves the app's menu bar black over a full-screen window.
 *
 * One instance per process: the constructor registers IPC and `screen` listeners that
 * live as long as the app. Do not construct one per pick, or the handlers stack up.
 */
export class CaptureOverlayWindows implements OverlayPort {
  private readonly deps: CaptureOverlayDeps;
  private entries: OverlayEntry[] = [];
  private session: PickSession | null = null;
  private hiddenWait: HiddenWait | null = null;
  private hiding: Promise<void> | null = null;
  /** The mode every overlay renders right now. */
  private mode: CaptureMode = "frame";
  /** Why the current session opened; written into every overlay's query. */
  private intent: CaptureIntent = "capture";
  private hoverDisplayId: number | null = null;
  /** Frame mode only: the one display that shows the frame; `null` in every other mode. */
  private frameDisplayId: number | null = null;
  /** The display whose window takes keyboard focus when shown (and when the frame moves). */
  private focusDisplayId: number | null = null;
  /** Window mode's list: `null` until the lister answers, `[]` when it found none. */
  private windows: ListedWindow[] | null = null;
  /** The next pick's windows, loaded hidden (see `OverlayWarmup`). */
  private spares: Spares | null = null;
  private warmTimer: ReturnType<typeof setTimeout> | null = null;
  /** Why the last pick opened (after any P / V switch): the warm-up guesses the next from it. */
  private lastIntent: CaptureIntent | null = null;
  /** `dispose()` ran: the app is quitting, so no window is loaded again. */
  private disposed = false;
  /** The last pick's id; every pick gets the next one. */
  private lastSessionId = 0;
  /**
   * The displays, language or theme changed while a pick was open: its windows were laid out
   * or loaded for the old ones, so they are destroyed at the end instead of kept.
   */
  private keptStale = false;
  /**
   * True while the overlay runs its own recording countdown: Esc then belongs to the
   * renderer (it cancels only the countdown). Reset on every session start and end.
   */
  private counting = false;

  constructor(deps: Partial<CaptureOverlayDeps> = {}) {
    this.deps = { ...electronDeps(), ...deps };
    this.registerListeners();
  }

  pick(
    requested: OverlayUi,
    displays: Display[],
    intent: CaptureIntent = "capture",
  ): Promise<OverlayAnswer> {
    // Quitting: a pick that arrives now (an IPC from the main window as it closes) must not
    // open the windows the quit would then wait on.
    if (this.disposed || this.session || displays.length === 0) {
      return Promise.resolve({ kind: "cancelled" });
    }
    this.counting = false;
    // A disabled mode opens in Frame, the same fallback the page and the tray show.
    const ui: OverlayUi = this.deps.enabledModes.includes(requested) ? requested : "frame";

    return new Promise<OverlayAnswer>((resolve) => {
      this.keptStale = false;
      this.session = {
        id: ++this.lastSessionId,
        displays,
        displayIds: new Set(displays.map((display) => display.id)),
        windowsRequested: false,
        settle: resolve,
        shown: 0,
        watchdog: null,
        frameReports: [],
        confirming: false,
      };
      this.mode = ui;
      this.intent = intent;
      this.hoverDisplayId = null;
      this.windows = null;
      const { frameDisplayId, underCursor } = this.initialFrame(ui, displays, intent);
      this.frameDisplayId = frameDisplayId;
      // Keyboard focus (Esc, Enter, 1/2/3): the Frame's Enter only works in the window
      // that holds the frame, so there focus follows the frame, not the pointer.
      this.focusDisplayId = this.frameDisplayId ?? displays[Math.max(0, underCursor)].id;
      // Windows kept or loaded ahead for the same displays are used as they are, whatever the
      // mode, intent or frame display: those reach them as state. Any others (the displays
      // changed) are thrown away, and this pick loads its own.
      const spares = this.spares;
      this.spares = null;
      if (spares && spares.key === this.spareKey(displays)) {
        markRecordTiming("overlay spares reused");
        spares.entries.forEach((entry, index) => {
          entry.displayBounds = displays[index]!.bounds;
          entry.workArea = displays[index]!.workArea;
        });
        this.entries.push(...spares.entries);
      } else {
        markRecordTiming("overlay loaded fresh");
        this.destroySpares(spares);
        const queries = this.spareQueries(displays);
        displays.forEach((display, index) => {
          this.entries.push(this.createOverlay(display, queries[index]!));
        });
      }
      // Window from the start: list in parallel with the overlays painting. On Windows the
      // PowerShell lister is slow to start (Add-Type compiles C#), so it starts with every
      // pick: by the time the user presses 2, the list has usually landed.
      if (ui === "window" || this.deps.platform === "win32") this.requestWindows();
      // Nothing else rescues a pick whose overlays never paint: the app is hidden and
      // every later capture would answer `cancelled` until restart.
      const session = this.session;
      session.watchdog = setTimeout(() => {
        session.watchdog = null;
        if (this.session === session) this.destroyAll();
      }, this.deps.readyTimeoutMs);
      // Spares that already painted are shown now; the others when they do.
      for (const entry of this.entries) if (entry.ready) this.reveal(entry);
    });
  }

  /**
   * Load the next pick's windows now, hidden (see `OverlayWarmup`). Main calls it once the
   * app has started; every pick that ends schedules it again by itself. No-op without a
   * warm-up, while a pick is open, or when spares are already loaded.
   */
  prewarm(): void {
    this.scheduleWarm(0);
  }

  /** Throw the spares away and load them again (the next pick changed: mode, language). */
  refreshSpares(): void {
    // An open pick's windows are not spares yet, but they would be kept when it ends.
    if (this.session) this.keptStale = true;
    if (!this.spares) return;
    this.destroySpares(this.spares);
    this.spares = null;
    this.scheduleWarm(this.deps.warmDelayMs);
  }

  /**
   * One frame at a time: it starts on the display the frame was last used on for this intent
   * (screenshot and recording each remember theirs), else where the pointer is, else on the
   * primary display (else the first picked one), and the user moves it by clicking another
   * display.
   */
  private initialFrame(
    ui: OverlayUi,
    displays: Display[],
    intent: CaptureIntent,
  ): { frameDisplayId: number | null; underCursor: number } {
    const cursor = this.deps.cursorPoint();
    const underCursor = displays.findIndex((display) => contains(display.bounds, cursor));
    if (ui !== "frame") return { frameDisplayId: null, underCursor };
    const primary = this.deps.primaryDisplayId();
    const last = this.deps.frameMemory.lastDisplay(intent);
    const frame =
      displays.find((display) => display.id === last) ??
      displays[underCursor] ??
      displays.find((display) => display.id === primary) ??
      displays[0];
    return { frameDisplayId: frame!.id, underCursor };
  }

  /**
   * What decides whether spares fit `displays`: their queries without the work area, which
   * changes with the Space (menu bar, full screen) and reaches a window as state.
   */
  private spareKey(displays: Display[]): string {
    return this.spareQueries(displays)
      .map((query) => query.replace(/&work=[^&]*/, ""))
      .join("|");
  }

  /** What the spares of `displays` load: independent of mode, intent and frame (`overlaySpareQuery`). */
  private spareQueries(displays: Display[]): string[] {
    const displayIds = displays.map((display) => display.id);
    return displays.map((display, index) => overlaySpareQuery(display, index + 1, displayIds));
  }

  /**
   * Quit: cancel the warm-up, drop the spares and any open pick's windows for good (no
   * `beforeunload` round trip), and never load another. The windows this class creates after
   * the quit began are exactly what keeps Electron's quit waiting forever (NIW2-548).
   */
  dispose(): void {
    this.disposed = true;
    if (this.warmTimer) {
      clearTimeout(this.warmTimer);
      this.warmTimer = null;
    }
    const spares = this.spares;
    this.spares = null;
    this.destroySpares(spares);
    this.destroyAll();
  }

  private scheduleWarm(delayMs: number): void {
    if (this.disposed || !this.deps.warmup || this.warmTimer) return;
    this.warmTimer = setTimeout(() => {
      this.warmTimer = null;
      this.warm();
    }, delayMs);
  }

  private warm(): void {
    const warmup = this.deps.warmup;
    if (!warmup || this.session || this.spares) return;
    if (!warmup.canWarm()) {
      this.scheduleWarm(this.deps.warmRetryMs);
      return;
    }
    const next = warmup.next(this.lastIntent);
    if (!next || next.displays.length === 0) return;
    const queries = this.spareQueries(next.displays);
    this.spares = {
      key: this.spareKey(next.displays),
      entries: next.displays.map((display, index) => this.createOverlay(display, queries[index]!)),
    };
  }

  private destroySpares(spares: Spares | null): void {
    for (const { window } of spares?.entries ?? []) {
      if (!window.isDestroyed()) window.destroy();
    }
  }

  /** A spare that broke (crash, failed load, closed): drop them all, a pick loads its own. */
  private dropSpareFor(entry: OverlayEntry): void {
    const spares = this.spares;
    if (!spares?.entries.includes(entry)) return;
    this.spares = null;
    this.destroySpares(spares);
    this.scheduleWarm(this.deps.warmDelayMs);
  }

  hideAll(): Promise<void> {
    // One hide at a time: a second call shares the wait already running.
    this.hiding ??= this.hideAndWait().finally(() => {
      this.hiding = null;
    });
    return this.hiding;
  }

  private async hideAndWait(): Promise<void> {
    const live = this.liveEntries();
    if (live.length === 0) return;

    for (const { window } of live) {
      window.hide();
      this.setSpaceBehavior(window, false);
    }
    // The window server needs a tick to take the windows off screen …
    await new Promise<void>((resolve) => setTimeout(resolve, 0));

    // … and each renderer one animation frame, so its last painted frame is gone too.
    const waiting = new Set(this.liveEntries().map(({ window }) => window.webContents.id));
    if (waiting.size === 0) return;
    let finish = (): void => {};
    const done = new Promise<void>((resolve) => {
      const cap = setTimeout(() => finish(), HIDDEN_ACK_CAP_MS);
      finish = () => {
        clearTimeout(cap);
        if (this.hiddenWait?.done === done) this.hiddenWait = null;
        resolve();
      };
    });
    this.hiddenWait = { waiting, done, finish };
    for (const { window } of this.liveEntries()) {
      window.webContents.send(IPC_CHANNELS.screenshotOverlayHiddenAck);
    }
    return done;
  }

  /** Push the list into the state every overlay renders. Ignored when no pick is open. */
  private setWindows(list: ListedWindow[]): void {
    if (!this.session) return;
    this.windows = list;
    this.broadcastState();
  }

  /**
   * Ask the lister once per pick. Failure 2: a lister that throws or rejects answers an
   * empty list, so Window says "No windows on this display" instead of hanging; a list
   * that lands after its pick ended is dropped.
   */
  private requestWindows(): void {
    const session = this.session;
    if (!session || session.windowsRequested) return;
    // Window mode is off: no list is ever needed, so no osascript/powershell is spawned.
    if (!this.deps.enabledModes.includes("window")) return;
    session.windowsRequested = true;
    let listing: Promise<ListedWindow[]>;
    try {
      listing = this.deps.windowLister.list(session.displays);
    } catch (error) {
      listing = Promise.reject(error);
    }
    void listing
      .then((list) => (Array.isArray(list) ? list : []))
      .catch((error: unknown) => {
        console.warn("[screenshot] window list failed", error);
        return [];
      })
      .then((list) => {
        if (this.session === session) this.setWindows(list);
      });
  }

  /** True while an overlay is up waiting for the user's answer (not once it answered). */
  isPicking(): boolean {
    return !!this.session?.settle;
  }

  /** The intent the open pick shows right now (after any P / V switch); null with none open. */
  currentIntent(): CaptureIntent | null {
    return this.session?.settle ? this.intent : null;
  }

  /**
   * Switch the open pick between Screenshot and Record, as P / V on an overlay do: every
   * overlay re-renders and confirms with the new intent. No-op with no pick open, for the
   * intent already showing, and for `instant`, which opens no overlay.
   */
  switchIntent(intent: CaptureIntent): void {
    if (!this.session?.settle) return;
    if ((intent !== "capture" && intent !== "record") || intent === this.intent) return;
    this.intent = intent;
    this.broadcastState();
  }

  /** Answer the open pick `cancelled`, exactly as Esc does; the provider tears the windows down. */
  cancelPick(): void {
    this.answer({ kind: "cancelled" });
  }

  /**
   * End the pick session and keep its windows for the next one (NIW2-878): hidden, out of
   * every Space, and told to forget the pick, so the next press shows them at once instead of
   * waiting for a reload. The windows are destroyed instead when they cannot serve a later pick:
   * the app is quitting, a window went away, or the displays, language or theme changed under
   * the pick. Safe to call with no pick open.
   */
  endPick(): void {
    const keep =
      !this.disposed &&
      !this.keptStale &&
      this.session !== null &&
      !this.spares &&
      this.entries.length > 0 &&
      this.entries.every(({ window }) => !window.isDestroyed());
    if (!keep) {
      this.destroyAll();
      return;
    }
    const { entries, session } = this.closeSession();
    for (const { window } of entries) {
      window.hide();
      this.setSpaceBehavior(window, false);
      // The renderer drops the pick it showed, so a stale frame never flashes on the next one.
      window.webContents.send(IPC_CHANNELS.screenshotOverlayReset);
    }
    this.spares = { key: this.spareKey(session!.displays), entries };
    this.hiddenWait?.finish();
    session!.settle?.({ kind: "cancelled" });
  }

  /** Destroy every window of the pick and schedule new spares: the pick cannot be reused. */
  destroyAll(): void {
    const { entries, session } = this.closeSession();
    for (const { window } of entries) {
      if (!window.isDestroyed()) window.destroy();
    }
    this.hiddenWait?.finish();
    session?.settle?.({ kind: "cancelled" });
    // The next pick's windows load once this one's shot or take is under way.
    this.scheduleWarm(this.deps.warmDelayMs);
  }

  /** Clear everything the open pick owned except its windows, which the caller disposes of. */
  private closeSession(): { entries: OverlayEntry[]; session: PickSession | null } {
    const entries = this.entries;
    this.entries = [];
    const session = this.session;
    this.session = null;
    this.counting = false;
    this.keptStale = false;
    if (session) this.lastIntent = this.intent;
    this.hoverDisplayId = null;
    this.frameDisplayId = null;
    this.focusDisplayId = null;
    this.windows = null;
    if (session?.watchdog) clearTimeout(session.watchdog);
    return { entries, session };
  }

  /** One overlay window for `display`, loading `query`; shown once it paints and a pick is open. */
  private createOverlay(display: Display, query: string): OverlayEntry {
    const darwin = this.deps.platform === "darwin";
    const window = this.deps.createWindow({
      ...display.bounds,
      ...(darwin ? { type: "panel" } : {}),
      show: false,
      frame: false,
      transparent: true,
      backgroundColor: "#00000000",
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      hasShadow: false,
      enableLargerThanScreen: true,
      alwaysOnTop: true,
      focusable: true,
      // macOS: the first click on an overlay that is not the key window must act (pick
      // that display, grab a handle), not merely make the window key.
      acceptFirstMouse: true,
      webPreferences: withFlagOverrides({
        preload: join(__dirname, "../preload/index.js"),
        sandbox: false,
        backgroundThrottling: false,
      }),
    });
    // Above full-screen apps on macOS and above the taskbar on Windows.
    window.setAlwaysOnTop(true, "screen-saver");
    const protect = this.deps.protectContent();
    if (protect) window.setContentProtection(true);

    const entry: OverlayEntry = {
      window,
      displayId: display.id,
      displayBounds: display.bounds,
      workArea: display.workArea,
      ready: false,
      protected: protect,
    };
    // The panel was made at the floating level, below the menu bar, where the OS can clamp its frame.
    this.syncBounds(entry);
    window.once("ready-to-show", () => {
      entry.ready = true;
      // A spare waits hidden for its pick; one whose pick ended is kept, not in `entries`, and waits for the next.
      if (this.entries.includes(entry)) this.reveal(entry);
    });
    window.on("closed", () => {
      this.dropSpareFor(entry);
      this.forget(entry);
    });
    // A crashed renderer leaves its window open: invisible, screen-covering and eating
    // clicks, with no overlay left to press Esc in. Cancel and tear the session down.
    window.webContents.on("render-process-gone", () => {
      this.dropSpareFor(entry);
      if (this.entries.includes(entry)) this.destroyAll();
    });
    // A load that fails or a renderer that hangs leaves a window nobody can answer.
    window.webContents.on("did-fail-load", (_event, errorCode, _description, _url, isMainFrame) => {
      if (errorCode === ERR_ABORTED || isMainFrame === false) return;
      this.dropSpareFor(entry);
      if (this.entries.includes(entry)) this.destroyAll();
    });
    window.webContents.on("unresponsive", () => {
      this.dropSpareFor(entry);
      if (this.entries.includes(entry)) this.destroyAll();
    });
    // Esc from main, so cancelling does not depend on which renderer holds keyboard focus.
    window.webContents.on("before-input-event", (event, input) => {
      if (input.type !== "keyDown" || input.key !== "Escape") return;
      if (!this.entries.includes(entry)) return;
      // The overlay's own countdown: the key goes to the renderer, which cancels only it.
      if (this.counting) return;
      event.preventDefault();
      this.answer({ kind: "cancelled" });
    });

    this.deps.loadRenderer(window, query);
    return entry;
  }

  /** Show a painted window of the open pick. */
  private reveal(entry: OverlayEntry): void {
    const { window, displayId } = entry;
    // Answered or destroyed before it painted: never show a stale overlay.
    if (window.isDestroyed() || !this.session?.settle) return;
    this.setSpaceBehavior(window, true);
    this.syncBounds(entry);
    // A spare warmed before a take is protected now; one protected for a take that has
    // ended is exposed again, so a plain screenshot behaves as it always did.
    const protect = this.deps.protectContent();
    if (protect !== entry.protected) {
      entry.protected = protect;
      window.setContentProtection(protect);
    }
    // The state first: a spare learns its mode, intent and frame display here, and it paints
    // nothing until it has them.
    const sentOffset = this.sendState(entry);
    // `show()` also makes the window key, so with several displays whichever overlay
    // painted LAST took the keyboard and Enter / ⌘C on the frame went nowhere. Only the
    // focus target is shown active; the others never take focus on their own.
    if (displayId === this.focusDisplayId) {
      window.show();
      window.focus();
    } else {
      window.showInactive();
    }
    // The OS can constrain the frame only once the window is on screen.
    const shownOffset = this.measureOffset(entry);
    if (shownOffset.x !== sentOffset.x || shownOffset.y !== sentOffset.y) this.sendState(entry);
    if (this.intent === "record") markRecordTiming(`overlay shown on display ${displayId}`);
    const session = this.session;
    session.shown += 1;
    if (session.shown >= this.entries.length && session.watchdog) {
      clearTimeout(session.watchdog);
      session.watchdog = null;
    }
  }

  /** Ask the OS for the display's exact bounds, which a clamped or Space-moved window may have lost. */
  private syncBounds({ window, displayBounds }: OverlayEntry): void {
    if (window.isDestroyed()) return;
    if (this.deps.platform === "darwin" && window.setResizable) {
      window.setResizable(true);
      window.setBounds(displayBounds);
      window.setResizable(false);
    } else {
      window.setBounds(displayBounds);
    }
  }

  /** Join every Space, full-screen ones included, while shown; leave them when hidden. */
  private setSpaceBehavior(window: OverlayWindow, open: boolean): void {
    if (this.deps.platform !== "darwin" || window.isDestroyed()) return;
    window.setVisibleOnAllWorkspaces(open, {
      visibleOnFullScreen: open,
      skipTransformProcessType: true,
    });
  }

  /** A window that went away on its own (crash, closed by the OS): cancel an open pick. */
  private forget(entry: OverlayEntry): void {
    // A late `closed` from an earlier session must not cancel the current one.
    if (!this.entries.includes(entry)) return;
    this.entries = this.entries.filter((candidate) => candidate !== entry);
    // A closed window can no longer ack; stop waiting for it.
    this.ackFrom(null);
    this.answer({ kind: "cancelled" });
  }

  private measureOffset({ window, displayBounds }: OverlayEntry): WindowOriginOffset {
    return windowOriginOffset(window.getBounds(), displayBounds);
  }

  private sendState(entry: OverlayEntry): WindowOriginOffset {
    const windowOffset = this.measureOffset(entry);
    const state: OverlayState = {
      session: this.session?.id ?? 0,
      mode: this.mode,
      intent: this.intent,
      bounds: entry.displayBounds,
      work: entry.workArea,
      hoverDisplayId: this.hoverDisplayId,
      frameDisplayId: this.frameDisplayId,
      windows: this.windows,
      // Window: where the pointer is now, so a picker can highlight under a still pointer.
      ...(this.windows !== null ? { cursor: this.deps.cursorPoint() } : {}),
      ...(windowOffset.x !== 0 || windowOffset.y !== 0 ? { windowOffset } : {}),
    };
    entry.window.webContents.send(IPC_CHANNELS.screenshotOverlayState, state);
    return windowOffset;
  }

  private broadcastState(): void {
    for (const entry of this.liveEntries()) this.sendState(entry);
  }

  private answer(answer: OverlayAnswer): void {
    const settle = this.session?.settle;
    if (!this.session || !settle) return;
    this.session.settle = null;
    this.remember(this.session, answer);
    settle(answer);
  }

  /**
   * The one write a pick makes to the frame memory (NIW2-878). Closing without an answer (Esc,
   * a second press of the key) keeps the display the frame was on, for the intent the pick
   * closed in, and the last rectangle the Frame box reported on each display, for the intent
   * it was drawn in. A Screen answer keeps the display it chose. A confirmed frame is written
   * by the overlay with its answer, so nothing is saved here for it, and nothing is ever
   * saved while a frame is dragged.
   */
  private remember(session: PickSession, answer: OverlayAnswer): void {
    const updates: FrameMemoryUpdate[] = [];
    if (answer.kind === "cancelled") {
      // The overlay is already writing the confirmed frame (and its display): a second write
      // for the same close would only repeat it.
      if (session.confirming) return;
      const closing = this.intent === "record" ? "record" : "capture";
      for (const intent of ["capture", "record"] as const) {
        const areas = session.frameReports
          .filter((report) => report.intent === intent)
          .map(({ intent: _intent, ...area }) => area);
        // The closing intent keeps the display the frame is on; the other keeps where it was drawn.
        const displayId =
          intent === closing ? this.frameDisplayId : (areas.at(-1)?.displayId ?? null);
        if (displayId !== null || areas.length > 0) updates.push({ intent, displayId, areas });
      }
    } else if (answer.kind === "display") {
      updates.push({
        intent: isRecordAction(answer.action) ? "record" : "capture",
        displayId: answer.displayId,
        areas: [],
      });
    }
    if (updates.length === 0) return;
    try {
      this.deps.frameMemory.save(updates);
    } catch (error) {
      console.warn("[screenshot] could not remember the frame", error);
    }
  }

  private ackFrom(senderId: number | null): void {
    const wait = this.hiddenWait;
    if (!wait) return;
    if (senderId !== null) wait.waiting.delete(senderId);
    const live = new Set(this.liveEntries().map(({ window }) => window.webContents.id));
    for (const id of wait.waiting) if (!live.has(id)) wait.waiting.delete(id);
    if (wait.waiting.size === 0) wait.finish();
  }

  private liveEntries(): OverlayEntry[] {
    return this.entries.filter(({ window }) => !window.isDestroyed());
  }

  private displayOf(event: SenderEvent): number | null {
    const entry = this.liveEntries().find(
      ({ window }) => window.webContents.id === event.sender.id,
    );
    return entry ? entry.displayId : null;
  }

  /** Make `displayId`'s overlay the key window (once; `force` re-focuses it anyway). */
  private focusOn(displayId: number, force = false): void {
    if (!force && this.focusDisplayId === displayId) return;
    this.focusDisplayId = displayId;
    this.liveEntries()
      .find((entry) => entry.displayId === displayId)
      ?.window.focus();
  }

  private ownsSender(event: SenderEvent): boolean {
    return this.liveEntries().some(({ window }) => window.webContents.id === event.sender.id);
  }

  private registerListeners(): void {
    // The renderer's listener is attached now: whatever state went out before it is resent.
    this.deps.ipc.on(IPC_CHANNELS.screenshotOverlayStateRequest, (event) => {
      if (!this.session) return;
      const entry = this.liveEntries().find(
        ({ window }) => window.webContents.id === event.sender.id,
      );
      if (entry) this.sendState(entry);
    });

    this.deps.ipc.on(IPC_CHANNELS.screenshotOverlayAnswer, (event, payload) => {
      if (!this.session?.settle || !this.ownsSender(event)) return;
      // A window kept from the previous pick may still be answering it: drop that.
      const from = (payload as { session?: unknown } | undefined)?.session;
      if (from !== undefined && from !== this.session.id) return;
      const answer = parseAnswer(payload, this.session.displayIds, this.windows);
      if (answer) this.answer(answer);
    });

    // Frame mode: the box settled (a drag ended, a ratio was chosen). Kept in memory only; it
    // is saved, once, if the pick closes.
    this.deps.ipc.on(IPC_CHANNELS.screenshotOverlayFrame, (event, payload) => {
      if (!this.session?.settle || !this.ownsSender(event)) return;
      const report = payload as
        | {
            displayId?: unknown;
            rect?: unknown;
            ratio?: unknown;
            session?: unknown;
            confirming?: unknown;
          }
        | undefined;
      // Only the Frame box sends this, and it always knows its pick: no id, no report.
      if (!report || report.session !== this.session.id) return;
      const displayId = report.displayId;
      if (!isFiniteNumber(displayId) || !this.session.displayIds.has(displayId)) return;
      const rect = parseRect(report.rect);
      if (!rect) return;
      const ratio = isRecordingRatio(report.ratio) ? report.ratio : undefined;
      if (report.confirming === true) this.session.confirming = true;
      // The latest report of a display replaces the one before and moves to the end, so the
      // order is how recently each display was used.
      const intent = this.intent === "record" ? "record" : "capture";
      this.session.frameReports = [
        ...this.session.frameReports.filter(
          (earlier) => earlier.intent !== intent || earlier.displayId !== displayId,
        ),
        { intent, displayId, rect, ...(ratio ? { ratio } : {}) },
      ];
    });

    this.deps.ipc.on(IPC_CHANNELS.screenshotOverlayHover, (event, payload) => {
      if (!this.session || !this.ownsSender(event)) return;
      const displayId = (payload as { displayId?: unknown } | undefined)?.displayId;
      const next =
        isFiniteNumber(displayId) && this.session.displayIds.has(displayId) ? displayId : null;
      // Window: each overlay highlights the window under the pointer on its own display, and
      // Enter / ⌘C act on that highlight, so the keyboard follows the pointer across displays.
      // Only a renderer's report about its own (shown) window moves the focus.
      if (this.mode === "window" && this.session.settle && next !== null) {
        if (next === this.displayOf(event)) this.focusOn(next);
      }
      // Two renderers race when the pointer crosses displays: A's "left" can arrive after
      // B's "entered". Only the hovered display's own window may clear the hover.
      if (next === null && this.displayOf(event) !== this.hoverDisplayId) return;
      if (next === this.hoverDisplayId) return;
      this.hoverDisplayId = next;
      this.broadcastState();
    });

    // Frame mode: a click on a display that does not hold the frame moves it there.
    this.deps.ipc.on(IPC_CHANNELS.screenshotOverlayFrameDisplay, (event, payload) => {
      if (!this.session?.settle || this.frameDisplayId === null || !this.ownsSender(event)) return;
      const displayId = (payload as { displayId?: unknown } | undefined)?.displayId;
      if (!isFiniteNumber(displayId) || !this.session.displayIds.has(displayId)) return;
      if (displayId === this.frameDisplayId) return;
      this.frameDisplayId = displayId;
      // Enter lives in the window that now holds the frame: make it the key window.
      this.focusOn(displayId, true);
      this.broadcastState();
    });

    // The mode pill (or keys 1–3) on any overlay: every overlay re-renders in that mode.
    this.deps.ipc.on(IPC_CHANNELS.screenshotOverlayMode, (event, payload) => {
      if (!this.session?.settle) return;
      const sender = this.displayOf(event);
      if (sender === null) return;
      const mode = (payload as { mode?: unknown } | undefined)?.mode;
      if (!isCaptureMode(mode) || !this.deps.enabledModes.includes(mode) || mode === this.mode) {
        return;
      }
      this.mode = mode;
      // The frame lives only in Frame; entering it puts it where the user asked from.
      this.frameDisplayId = mode === "frame" ? sender : null;
      if (mode === "frame") this.focusOn(sender, true);
      if (mode === "window") this.requestWindows();
      this.broadcastState();
    });

    // P / V or the switch on one overlay: every overlay confirms with the same intent, so a
    // click on another display never takes a screenshot after the user chose Record.
    this.deps.ipc.on(IPC_CHANNELS.screenshotOverlayIntent, (event, payload) => {
      if (!this.session?.settle || this.displayOf(event) === null) return;
      const intent = (payload as { intent?: unknown } | undefined)?.intent;
      // The overlay only switches between the two choices it offers; `instant` opens none.
      if (intent === "capture" || intent === "record") this.switchIntent(intent);
    });

    // The overlay's own countdown started or ended: while it runs, main does not take Esc.
    this.deps.ipc.on(IPC_CHANNELS.screenshotOverlayCounting, (event, payload) => {
      if (!this.session?.settle || !this.ownsSender(event)) return;
      const active = (payload as { active?: unknown } | undefined)?.active;
      if (active === true || active === false) this.counting = active;
    });

    // "More settings": cancel exactly as Esc does, then show the settings once that has run.
    this.deps.ipc.on(IPC_CHANNELS.screenshotOverlayOpenRecordSettings, (event) => {
      if (!this.session?.settle || !this.ownsSender(event)) return;
      this.answer({ kind: "cancelled" });
      // The cancel travels through the pick's promise chain (microtasks) to the capture
      // flow's `afterCapture`, which leaves the main window hidden; showing it after that.
      setImmediate(() => this.deps.openRecordSettings());
    });

    this.deps.ipc.on(IPC_CHANNELS.screenshotOverlayHiddenAck, (event) => {
      if (this.ownsSender(event)) this.ackFrom(event.sender.id);
    });

    // Failure 6: a display going away while the overlay is up cancels the whole pick,
    // and its window (now orphaned off-screen) goes with the rest.
    this.deps.screen.on("display-removed", (_event, display) => {
      // Spares were laid out for the old displays.
      this.refreshSpares();
      if (!this.session?.settle || !this.session.displayIds.has(display.id)) return;
      this.destroyAll(); // settles the pick with `cancelled`
    });
    this.deps.screen.on("display-added", () => this.refreshSpares());
    this.deps.screen.on("display-metrics-changed", () => this.refreshSpares());
  }
}
