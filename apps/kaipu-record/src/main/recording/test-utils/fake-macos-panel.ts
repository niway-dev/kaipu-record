import { vi } from "vitest";

/**
 * A test double for the macOS `NSPanel` behind a `BrowserWindow`, modelling the AppKit rules
 * that shipped four overlay/shade misalignments past unit tests whose `setBounds` was a
 * plain spy:
 * - a window below the "pop-up-menu" level is constrained to the work area (the menu bar),
 *   which moves `y` down and shortens the height with it;
 * - a non-resizable window moves on `setBounds` but keeps its old size;
 * - a Space switch re-evaluates the frame and reports it as `moved` and `resized`.
 *
 * Test-only: nothing in production imports it.
 */

export interface PanelRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PanelDisplay {
  bounds: PanelRect;
  /** The part of `bounds` below the menu bar, in global coordinates. */
  workArea: PanelRect;
}

/** `NSWindow` levels the model cares about, lowest first. */
const LEVELS = [
  "normal",
  "floating",
  "torn-off-menu",
  "modal-panel",
  "main-menu",
  "status",
  "pop-up-menu",
  "screen-saver",
] as const;

export type PanelLevel = (typeof LEVELS)[number];

type Listener = () => void;

let nextWebContentsId = 1;

const contains = (rect: PanelRect, x: number, y: number): boolean =>
  x >= rect.x && x < rect.x + rect.width && y >= rect.y && y < rect.y + rect.height;

export class FakeMacOSPanel {
  /** The displays of the fake desktop; replace the array and edit `workArea` per test. */
  static desktop: PanelDisplay[] = [];
  static created: FakeMacOSPanel[] = [];

  level: PanelLevel = "normal";
  resizable: boolean;
  visible = false;
  /** Every `moved`/`resized` the OS raises right after our own `setBounds`. */
  emitOnSetBounds = false;
  /** The constraint lands later, at `settle()`, as AppKit does on a following tick. */
  deferClamp = false;

  private bounds: PanelRect;
  private destroyed = false;
  private readonly listeners = new Map<string, Set<Listener>>();
  private readonly onceListeners = new Map<string, Listener>();

  setAlwaysOnTop = vi.fn((flag: boolean, level: PanelLevel = "floating") => {
    this.level = flag ? level : "normal";
  });
  setVisibleOnAllWorkspaces = vi.fn();
  setContentProtection = vi.fn();
  setIgnoreMouseEvents = vi.fn();
  moveTop = vi.fn();
  setResizable = vi.fn((resizable: boolean) => {
    this.resizable = resizable;
  });
  setBounds = vi.fn((requested: PanelRect) => {
    const sized = this.resizable
      ? requested
      : { ...requested, width: this.bounds.width, height: this.bounds.height };
    this.bounds = this.deferClamp ? sized : this.constrain(sized);
    if (this.emitOnSetBounds) this.emitGeometry();
  });
  show = vi.fn(() => this.reveal());
  showInactive = vi.fn(() => this.reveal());
  hide = vi.fn(() => {
    this.visible = false;
  });
  destroy = vi.fn(() => {
    this.destroyed = true;
    this.visible = false;
    this.emit("closed");
  });
  loadURL = vi.fn(async () => {});
  loadFile = vi.fn(async () => {});
  focus = vi.fn();
  webContents = { id: nextWebContentsId++, send: vi.fn(), on: vi.fn() };

  constructor(public options: Record<string, unknown>) {
    this.bounds = {
      x: Number(options["x"]),
      y: Number(options["y"]),
      width: Number(options["width"]),
      height: Number(options["height"]),
    };
    this.resizable = options["resizable"] !== false;
    if (options["alwaysOnTop"] === true) this.level = "floating";
    this.bounds = this.constrain(this.bounds);
    FakeMacOSPanel.created.push(this);
  }

  getBounds = (): PanelRect => ({ ...this.bounds });
  isVisible = (): boolean => this.visible;
  isDestroyed = (): boolean => this.destroyed;

  on = vi.fn((event: string, listener: Listener) => {
    const set = this.listeners.get(event) ?? new Set<Listener>();
    set.add(listener);
    this.listeners.set(event, set);
    return this;
  });
  removeListener = vi.fn((event: string, listener: Listener) => {
    this.listeners.get(event)?.delete(listener);
    return this;
  });
  once = vi.fn((event: string, listener: Listener) => {
    this.onceListeners.set(event, listener);
    return this;
  });

  listenerCount(event: string): number {
    return this.listeners.get(event)?.size ?? 0;
  }

  /** The page painted: Electron's `ready-to-show`. */
  paint(): void {
    this.onceListeners.get("ready-to-show")?.();
  }

  /** The constraint AppKit owes a deferred `setBounds`, reported as the OS reports it. */
  settle(): void {
    const constrained = this.constrain(this.bounds);
    if (sameRect(constrained, this.bounds)) return;
    this.bounds = constrained;
    this.emitGeometry();
  }

  /** The OS moves or resizes the window on its own, unconstrained and unasked. */
  osSetBounds(next: PanelRect): void {
    this.bounds = next;
    this.emitGeometry();
  }

  /**
   * `Control + Left/Right`: the Space under the panel has another work area (a full-screen
   * Space hides the menu bar). A visible panel gets its frame re-evaluated and told so.
   */
  simulateSpaceSwitch(workArea: PanelRect): void {
    const display = FakeMacOSPanel.desktop.find((candidate) =>
      contains(candidate.bounds, this.bounds.x, this.bounds.y),
    );
    if (display) display.workArea = workArea;
    if (!this.visible) return;
    this.bounds = this.constrain(this.bounds);
    this.emitGeometry();
  }

  private reveal(): void {
    this.visible = true;
    this.bounds = this.constrain(this.bounds);
  }

  private clamps(): boolean {
    return LEVELS.indexOf(this.level) < LEVELS.indexOf("pop-up-menu");
  }

  private constrain(requested: PanelRect): PanelRect {
    if (!this.clamps()) return requested;
    const display = FakeMacOSPanel.desktop.find((candidate) =>
      contains(candidate.bounds, requested.x, requested.y),
    );
    if (!display) return requested;
    const { workArea } = display;
    const y = Math.max(requested.y, workArea.y);
    const height = Math.min(requested.height, workArea.y + workArea.height - y);
    return { ...requested, y, height };
  }

  private emitGeometry(): void {
    this.emit("moved");
    this.emit("resized");
  }

  private emit(event: string): void {
    for (const listener of [...(this.listeners.get(event) ?? [])]) listener();
  }
}

function sameRect(a: PanelRect, b: PanelRect): boolean {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}
