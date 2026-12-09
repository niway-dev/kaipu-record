import { BrowserWindow, screen } from "electron";
import { join } from "path";
import { withFlagOverrides } from "../flag-overrides";
import { is } from "@electron-toolkit/utils";
import { IPC_CHANNELS } from "@shared/types";
import type { RecordingShadeState, RecordingShadeView } from "@shared/types/ipc";
import type { CaptureRect } from "@shared/types/screenshot-capture";
import {
  windowOriginOffset,
  ZERO_WINDOW_OFFSET,
  type WindowOriginOffset,
} from "@shared/capture-geometry";
import { markRecordTiming } from "./record-timing";

/** The slice of `Electron.Display` the shade reads. */
export interface ShadeDisplay {
  id: number;
  bounds: { x: number; y: number; width: number; height: number };
  /** Why: desktop/overlay-and-shade-windows (A scale change recreates the window). */
  scaleFactor?: number;
}

const WIDTH_TOLERANCE_PX = 2;

/** A drift the OS reverted within this long is not chased again; also the restore-rate window. */
const RESTORE_WINDOW_MS = 1_000;
/** Programmatic restores allowed per `RESTORE_WINDOW_MS`, whatever the OS does to the frame. */
const MAX_RESTORES_PER_WINDOW = 2;

type Frame = ShadeDisplay["bounds"];

function sameFrame(a: Frame, b: Frame): boolean {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

function sameGeometry(a: ShadeDisplay, b: ShadeDisplay): boolean {
  return (
    a.scaleFactor === b.scaleFactor &&
    a.bounds.x === b.bounds.x &&
    a.bounds.y === b.bounds.y &&
    a.bounds.width === b.bounds.width &&
    a.bounds.height === b.bounds.height
  );
}

/**
 * The marker over the recorded display (spec "Record capture modes" decision 4, extended by
 * its task 5 notes; no ADR amendment). While the countdown runs it dims everything outside
 * the chosen region and shows the number. While an area records it keeps the dark fill
 * outside the area and adds a pink border just outside it and a "REC · border not recorded"
 * tag; a whole-display recording gets only a pink border around the display, no fill (and
 * none at all where content protection cannot exclude it, see `canExcludeWindowFromCapture`).
 *
 * Three properties carry the whole design and are pinned by `floating-window-policy.test.ts`:
 * - content-protected, so the shade itself is never in the video;
 * - click-through (`setIgnoreMouseEvents(true)`) and not focusable, so the app being
 *   recorded keeps every click, scroll and key;
 * - a macOS `panel` joining full-screen Spaces with `skipTransformProcessType` (ADR 0029).
 *
 * On macOS it sits one level below the control bar and the camera bubble, so neither is ever
 * covered; elsewhere `onShown` lets the hub raise them after it, because Windows ignores the
 * levels and orders topmost windows by when they were shown.
 *
 * The window is loaded once, hidden and neutral (`prewarm`), and reused by every take: a
 * `show` only moves it onto its display and sends it the region and phase as state, so the
 * countdown does not wait for a renderer to load. `hide` keeps it and resets it to neutral
 * while it is off screen, so a reused window never repaints the previous take.
 */
export class RecordingShadeWindow {
  private window: BrowserWindow | null = null;
  /** What the current window covers, so a countdown shade can become the recording one. */
  private key: string | null = null;
  private rect: CaptureRect | null = null;
  /** The display the window was asked to cover; the offset is measured against its origin. */
  private displayBounds: ShadeDisplay["bounds"] | null = null;
  private windowDisplay: ShadeDisplay | null = null;
  private state: RecordingShadeState = { phase: "idle" };
  /** The page has painted once; before that, showing the window would show nothing. */
  private ready = false;
  /** Whether the shade should be on screen. A show that finds the page loading waits for it. */
  private wanted = false;
  /** The window is on screen (shown and not hidden since). */
  private visible = false;
  /** The callback of the `show` that is waiting for the page to load. */
  private pendingShown: (() => void) | undefined;
  /** Why: desktop/overlay-and-shade-windows (`onShown` outlives the pending show). */
  private lastOnShown: (() => void) | undefined;
  /** `destroy()` ran: the app is quitting, so no window is created again. */
  private disposed = false;
  /** Our own `setBounds` is running: the `moved`/`resized` it raises are not the OS's. */
  private syncingBounds = false;
  /** The offset the renderer last painted with. */
  private lastSentOffset: WindowOriginOffset = ZERO_WINDOW_OFFSET;
  /** The frame the OS undid our last restore with, and when; it is not chased again at once. */
  private lastDrift: { frame: Frame; at: number } | null = null;
  private restoreTimes: number[] = [];
  /** Removes the `moved`/`resized` listeners of the current window. */
  private detachGeometry: (() => void) | null = null;

  /**
   * Load the window hidden and neutral, so the first `show` of a take only sends it a state
   * (the way the control bar's window is kept). Call once the app is up; no-op when one exists.
   */
  prewarm(): void {
    if (this.disposed) return;
    this.ensureWindow(screen.getPrimaryDisplay());
  }

  /** Quit: drop the window for good (no `beforeunload` round trip) and never create another. */
  destroy(): void {
    this.disposed = true;
    this.hide();
    if (this.window && !this.window.isDestroyed()) this.window.destroy();
    this.window = null;
    this.windowDisplay = null;
  }

  /**
   * Cover `display`, marking `rect` (display-relative DIP) or, with `null`, the whole
   * display. A shade already up for the same region only changes phase; any other region
   * repaints the same window, moved onto its display.
   */
  show(
    display: ShadeDisplay,
    rect: CaptureRect | null,
    onShown?: () => void,
    state: RecordingShadeState = { phase: "recording" },
  ): void {
    // Quitting: nothing to cover, and a caller waiting on `onShown` must not wait forever.
    if (this.disposed) {
      onShown?.();
      return;
    }
    const key = JSON.stringify([display.id, display.bounds, rect]);
    if (this.hasWindow() && this.visible && this.key === key) {
      this.update(state);
      onShown?.();
      return;
    }
    if (this.hasWindow() && this.scaleChanged(display)) this.dropWindow();
    const existed = this.hasWindow();
    const reused = existed && this.ready;
    let window = this.ensureWindow(display);
    this.setSpaceBehavior(window, true);
    this.applyDisplayBounds(window, display.bounds);
    if (existed && !this.fitsDisplay(window, display.bounds)) {
      this.dropWindow();
      window = this.ensureWindow(display);
      this.setSpaceBehavior(window, true);
      this.applyDisplayBounds(window, display.bounds);
    }
    this.windowDisplay = display;
    this.key = key;
    this.rect = rect;
    this.displayBounds = display.bounds;
    this.resetRestoreGuard();
    this.state = state;
    this.wanted = true;
    this.pendingShown = onShown;
    this.lastOnShown = onShown;
    if (!this.ready) {
      markRecordTiming("countdown shade loaded fresh");
      return; // `ready-to-show` shows it with the latest state
    }
    if (reused) markRecordTiming("countdown shade reused");
    this.present(window);
  }

  /** A shade on screen follows its display; an idle one that no longer matches is replaced. */
  onDisplaysChanged(): void {
    const window = this.window;
    const placed = this.windowDisplay;
    if (this.disposed || !window || window.isDestroyed() || !placed) return;
    const current = screen.getAllDisplays().find((display) => display.id === placed.id);
    if (this.wanted) {
      if (!current) return;
      if (this.scaleChanged(current)) this.dropWindow();
      this.show(current, this.rect, this.lastOnShown, this.state);
      return;
    }
    if (current && sameGeometry(current, placed)) return;
    this.dropWindow();
    this.prewarm();
  }

  /** Change what the shade paints (the next countdown tick, or recording). */
  update(state: RecordingShadeState): void {
    this.state = state;
    if (this.window && !this.window.isDestroyed() && this.ready) this.send(this.window);
  }

  /**
   * Take the shade off screen, kept for the next take and reset to neutral while hidden: a
   * window shown again repaints on its next frame, so the last take's region and number must
   * already be gone.
   */
  hide(): void {
    this.wanted = false;
    this.visible = false;
    this.pendingShown = undefined;
    this.lastOnShown = undefined;
    this.key = null;
    this.rect = null;
    this.displayBounds = null;
    this.lastSentOffset = ZERO_WINDOW_OFFSET;
    this.resetRestoreGuard();
    this.state = { phase: "idle" };
    const window = this.window;
    if (!window || window.isDestroyed()) return;
    window.hide();
    this.setSpaceBehavior(window, false);
    if (this.ready) this.send(window);
  }

  private hasWindow(): boolean {
    return this.window !== null && !this.window.isDestroyed();
  }

  private scaleChanged(display: ShadeDisplay): boolean {
    const known = this.windowDisplay?.scaleFactor;
    return (
      known !== undefined && display.scaleFactor !== undefined && known !== display.scaleFactor
    );
  }

  private dropWindow(): void {
    const window = this.window;
    this.window = null;
    this.windowDisplay = null;
    this.ready = false;
    this.visible = false;
    this.key = null;
    this.detachGeometry?.();
    if (window && !window.isDestroyed()) window.destroy();
  }

  /**
   * Join every Space, full-screen ones included, only while the shade is on screen: a panel
   * that joined once at prewarm keeps whatever Space it was last shown on. Every call passes
   * `skipTransformProcessType`, or Electron hides the Dock icon and Kaipu leaves Cmd+Tab
   * (ADR 0029).
   */
  private setSpaceBehavior(window: BrowserWindow, open: boolean): void {
    if (process.platform !== "darwin" || window.isDestroyed()) return;
    window.setVisibleOnAllWorkspaces(open, {
      visibleOnFullScreen: open,
      skipTransformProcessType: true,
    });
  }

  /** A locked panel keeps its old size on a display of another size, so unlock it for the move. */
  private applyDisplayBounds(window: BrowserWindow, bounds: ShadeDisplay["bounds"]): void {
    this.syncingBounds = true;
    try {
      if (process.platform !== "darwin") {
        window.setBounds(bounds);
        return;
      }
      window.setResizable(true);
      window.setBounds(bounds);
      window.setResizable(false);
    } finally {
      this.syncingBounds = false;
    }
  }

  private resetRestoreGuard(): void {
    this.lastDrift = null;
    this.restoreTimes = [];
  }

  /**
   * The OS moved or resized the shade while it is up (a Space switch re-evaluates the frame
   * against the menu bar). Put it back once; then keep whatever it settled on and only tell
   * the renderer where that is. Three limits keep this from fighting the OS: our own
   * `setBounds` is not re-entered, a drift the OS already reverted is not chased again for a
   * second, and restores are capped per second.
   */
  private onOsGeometryChange(window: BrowserWindow): void {
    if (this.syncingBounds || !this.visible || !this.ready || !this.displayBounds) return;
    if (this.window !== window || window.isDestroyed()) return;
    this.restoreDrift(window, this.displayBounds);
    const offset = this.measureOffset(window);
    if (offset.x !== this.lastSentOffset.x || offset.y !== this.lastSentOffset.y) {
      this.send(window);
    }
  }

  private restoreDrift(window: BrowserWindow, bounds: Frame): void {
    const actual = window.getBounds();
    if (sameFrame(actual, bounds)) {
      this.lastDrift = null;
      return;
    }
    const now = Date.now();
    const drift = this.lastDrift;
    if (drift && sameFrame(drift.frame, actual) && now - drift.at < RESTORE_WINDOW_MS) return;
    this.restoreTimes = this.restoreTimes.filter((at) => now - at < RESTORE_WINDOW_MS);
    if (this.restoreTimes.length >= MAX_RESTORES_PER_WINDOW) return;
    this.restoreTimes.push(now);
    this.lastDrift = { frame: actual, at: now };
    this.applyDisplayBounds(window, bounds);
  }

  /** Why: desktop/overlay-and-shade-windows (The width check keeps a small tolerance). */
  private fitsDisplay(window: BrowserWindow, bounds: ShadeDisplay["bounds"]): boolean {
    const actual = window.getBounds();
    if (Math.abs(actual.width - bounds.width) > WIDTH_TOLERANCE_PX) return false;
    return actual.y !== bounds.y || actual.height === bounds.height;
  }

  /** Where the OS really put the window, which a frame constraint can move off the display. */
  private measureOffset(window: BrowserWindow): WindowOriginOffset {
    return this.displayBounds
      ? windowOriginOffset(window.getBounds(), this.displayBounds)
      : ZERO_WINDOW_OFFSET;
  }

  private send(window: BrowserWindow): WindowOriginOffset {
    const windowOffset = this.measureOffset(window);
    const view: RecordingShadeView = { ...this.state, rect: this.rect, windowOffset };
    window.webContents.send(IPC_CHANNELS.recordingShadeState, view);
    this.lastSentOffset = windowOffset;
    return windowOffset;
  }

  /** Paint the current region and state, then put the window on screen. */
  private present(window: BrowserWindow): void {
    // State first: the window is never on screen with the previous take's paint.
    const sentOffset = this.send(window);
    window.showInactive();
    // The OS can constrain the frame only once the window is on screen.
    const shownOffset = this.measureOffset(window);
    if (shownOffset.x !== sentOffset.x || shownOffset.y !== sentOffset.y) this.send(window);
    this.visible = true;
    const onShown = this.pendingShown;
    this.pendingShown = undefined;
    onShown?.();
  }

  private ensureWindow(display: ShadeDisplay): BrowserWindow {
    if (this.window && !this.window.isDestroyed()) return this.window;
    this.ready = false;
    this.visible = false;
    this.windowDisplay = display;
    const bounds = display.bounds;
    const { x, y, width, height } = bounds;
    const window = new BrowserWindow({
      x,
      y,
      width,
      height,
      ...(process.platform === "darwin" ? { type: "panel" } : {}),
      show: false,
      frame: false,
      transparent: true,
      backgroundColor: "#00000000",
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      focusable: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      hasShadow: false,
      enableLargerThanScreen: true,
      webPreferences: withFlagOverrides({
        preload: join(__dirname, "../preload/index.js"),
        sandbox: false,
        // Hidden between takes: a throttled page would answer the first state late.
        backgroundThrottling: false,
      }),
    });
    this.window = window;
    window.setIgnoreMouseEvents(true);
    window.setContentProtection(true);
    if (process.platform === "darwin") {
      // A "status" window is clamped below the menu bar, so go one sub-layer under the bar's
      // "screen-saver" instead.
      window.setAlwaysOnTop(true, "screen-saver", -1);
    } else {
      window.setAlwaysOnTop(true, "screen-saver");
    }
    // The panel starts floating-level, which clamps its frame; place it only after the raise.
    window.setBounds(bounds);

    const search = "?window=recording-shade";
    if (is.dev && process.env["ELECTRON_RENDERER_URL"]) {
      void window.loadURL(`${process.env["ELECTRON_RENDERER_URL"]}/${search}`);
    } else {
      void window.loadFile(join(__dirname, "../renderer/index.html"), { search });
    }
    window.once("ready-to-show", () => {
      if (this.window !== window || window.isDestroyed()) return;
      this.ready = true;
      // A show or phase change that arrived while the page loaded is applied now.
      if (this.wanted) this.present(window);
    });
    const onGeometryChange = (): void => this.onOsGeometryChange(window);
    window.on("moved", onGeometryChange);
    window.on("resized", onGeometryChange);
    const detach = (): void => {
      window.removeListener("moved", onGeometryChange);
      window.removeListener("resized", onGeometryChange);
    };
    this.detachGeometry = detach;
    window.on("closed", () => {
      detach();
      if (this.window !== window) return;
      this.window = null;
      this.ready = false;
      this.visible = false;
      this.key = null;
    });
    return window;
  }
}
