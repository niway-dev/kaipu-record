import { BrowserWindow, screen } from "electron";
import { release } from "node:os";
import { join } from "path";
import { withFlagOverrides } from "../flag-overrides";
import { is } from "@electron-toolkit/utils";
import {
  DEFAULT_CAMERA_BUBBLE,
  clampCameraBubbleSize,
  type CameraBubbleShape,
} from "@shared/camera-bubble";
import {
  BUBBLE_PAD,
  bubbleBoundsAt,
  bubbleBoundsInArea,
  bubbleSizeOf,
  type BubbleCorner,
  canExcludeWindowFromCapture,
  type Rect,
} from "./area-geometry";

/**
 * The floating webcam bubble. A frameless, transparent, always-on-top window
 * showing the live camera in a circle or a rounded square, for the user to see themselves.
 *
 * It starts at the bottom-left corner of the recorded area (or of the display) and the user
 * moves it by pressing on it and dragging. The drag is driven from the renderer's pointer
 * events (`beginMove` / `moveBy`), not by an OS drag region: main clamps every step inside
 * the recorded area, and the bubble keeps receiving the clicks its hover controls need. A
 * size change, from the settings UI or the resize grip, keeps the window's bottom-left
 * corner where it is, so the bubble grows up and to the right. The OS can neither move nor
 * resize the window itself. The position lives in memory only: per app session on the
 * display, and per take inside an area (each area recording starts at the area's corner,
 * where the overlay's placeholder showed it).
 *
 * It is content-protected from creation, so the screen recording never carries it: the face
 * is recorded in the take's own webcam file and composed on export, where the editor can move,
 * hide or restyle it (features/webcam). The protection is set right after the window exists, before
 * any capture stream could see it. Windows before 10 2004 cannot exclude a window from
 * capture (it comes out black), so there the bubble stays unprotected and the take records
 * no webcam file: the bubble appears in the screen recording, as it did before the track.
 * The same legacy path applies while a take records no webcam file (the camera was off when
 * it started, or its webcam did not open or ended): the hub's `protect` rule says so, and
 * `applyProtection` brings an existing window in line (`BubbleProtection`).
 *
 * During a take that records a webcam file, turning the camera off parks the window instead
 * (`park`): hidden, still protected, its renderer releasing the camera. Turning it on again
 * shows the same native window, which the running capture already leaves out; a new window
 * would not be (features/webcam, Decisions). Outside such a take the window is
 * destroyed, so the device is released whatever the renderer does.
 *
 * On macOS it is a `panel` and joins full-screen Spaces with
 * `skipTransformProcessType`: the bubble is destroyed and recreated on every
 * camera toggle outside a take, and each creation used to hide the Dock icon (and Cmd+Tab)
 * through Electron's default process transform. See desktop/overlay-and-shade-windows.
 */
export class CameraBubbleWindow {
  private window: BrowserWindow | null = null;
  /** `dispose()` ran: the app is quitting, so no window is created again. */
  private disposed = false;
  /** The recorded area (global DIP) while an area records; null otherwise. */
  private anchor: Rect | null = null;
  /** The size the grip is dragging to, until the release persists it. */
  private previewSize: number | null = null;
  /** Where the user dropped the bubble outside an area recording (kept across toggles). */
  private placedOnDisplay: BubbleCorner | null = null;
  /** Where the user dropped the bubble inside the current area (reset per area). */
  private placedInArea: BubbleCorner | null = null;
  /** The window's corner when the current move began; `moveBy` offsets from it. */
  private moveStart: BubbleCorner | null = null;
  /** Whether the current window is content-protected. */
  private protectedNow = false;
  /** The camera was turned off mid-take: the window is kept hidden until it comes back on. */
  private parked = false;

  /** `size` reads the persisted bubble size; injected so this class never reads disk. */
  constructor(
    private readonly size: () => number = () => DEFAULT_CAMERA_BUBBLE.size,
    /**
     * Whether the bubble should leave the screen capture now: the OS can exclude a window and
     * the active take (if any) records the face in its webcam file. Defaults to the OS alone.
     */
    private readonly protect: () => boolean = () =>
      canExcludeWindowFromCapture(process.platform, release()),
    /** The persisted shape: the window is as wide as it, so the clamp sees the visible bubble. */
    private readonly shape: () => CameraBubbleShape = () => DEFAULT_CAMERA_BUBBLE.shape,
  ) {}

  show(): void {
    if (this.disposed) return;
    this.parked = false;
    if (this.window && !this.window.isDestroyed()) {
      if (this.fits()) this.window.showInactive();
      return;
    }
    this.window = new BrowserWindow({
      width: DEFAULT_CAMERA_BUBBLE.size + 2 * BUBBLE_PAD,
      height: DEFAULT_CAMERA_BUBBLE.size + 2 * BUBBLE_PAD,
      ...(process.platform === "darwin" ? { type: "panel" } : {}),
      show: false,
      frame: false,
      transparent: true,
      backgroundColor: "#00000000",
      resizable: false,
      // Moved only through `moveBy`, which keeps it inside the recorded area: no drag region
      // in the renderer, and nothing the OS could move or resize on its own.
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      hasShadow: false,
      webPreferences: withFlagOverrides({
        preload: join(__dirname, "../preload/index.js"),
        sandbox: false,
        backgroundThrottling: false,
      }),
    });
    this.protectedNow = this.protect();
    if (this.protectedNow) this.window.setContentProtection(true);
    this.window.setAlwaysOnTop(true, "screen-saver");
    this.window.setVisibleOnAllWorkspaces(true, {
      visibleOnFullScreen: true,
      skipTransformProcessType: true,
    });

    if (is.dev && process.env["ELECTRON_RENDERER_URL"]) {
      void this.window.loadURL(`${process.env["ELECTRON_RENDERER_URL"]}/?window=camera-bubble`);
    } else {
      void this.window.loadFile(join(__dirname, "../renderer/index.html"), {
        search: "?window=camera-bubble",
      });
    }

    this.window.once("ready-to-show", () => {
      this.position();
      // Parked before it was ready (the camera turned off at once): it stays hidden.
      if (this.fits() && !this.parked) this.window?.showInactive();
    });
    this.window.on("closed", () => {
      this.window = null;
    });
  }

  /**
   * Bring an existing window's protection in line with `protect`, when a take starts or ends
   * or its webcam file ends. Called before a take's screen capture starts (its sessions are
   * created first), the change is in effect for that capture. Called while a capture already
   * runs (the webcam file ended mid-take: the bubble must come back into the recording), it
   * is best effort: whether a running ScreenCaptureKit stream picks up a window that drops
   * its protection is unverified (features/webcam, Decisions).
   */
  applyProtection(): void {
    if (!this.window || this.window.isDestroyed()) return;
    const next = this.protect();
    if (next === this.protectedNow) return;
    this.protectedNow = next;
    this.window.setContentProtection(next);
  }

  /**
   * Keep the bubble inside a recorded area (desktop/recording-pipeline): the bubble stays where the
   * user sees it relative to what is recorded, and the face of the take is composed on export
   * from the webcam file, not captured from this window (so the anchor no longer decides
   * whether the face is recorded, only where it is seeded). An area too small for it hides it
   * until the anchor is cleared; `null` returns it to its usual corner
   * (the caller shows it again if the camera is still on).
   */
  anchorTo(area: Rect | null): void {
    this.anchor = area;
    this.placedInArea = null;
    this.moveStart = null;
    if (!this.window || this.window.isDestroyed()) return;
    this.position();
    if (!this.fits()) this.window.hide();
  }

  /**
   * Re-read the persisted size and re-place the bubble (a settings change). Clears a grip
   * preview: the release that ended it is what persisted the size being applied now.
   */
  applySize(): void {
    this.previewSize = null;
    if (!this.window || this.window.isDestroyed()) return;
    this.position();
  }

  /**
   * Resize to `size` while the grip is dragged, without persisting. Returns the size
   * actually applied once the range and the area (or display) clamp it.
   */
  preview(size: number): number {
    this.previewSize = clampCameraBubbleSize(size);
    if (!this.window || this.window.isDestroyed()) return this.previewSize;
    const bounds = this.bounds();
    if (bounds) this.window.setBounds(bounds);
    return bounds ? bubbleSizeOf(bounds) : this.previewSize;
  }

  /** A press on the bubble: remember where the window is, for the `moveBy` calls after it. */
  beginMove(): void {
    if (!this.window || this.window.isDestroyed()) return;
    const { x, y, height } = this.window.getBounds();
    this.moveStart = { x, bottom: y + height };
  }

  /**
   * Move the bubble by the pointer's offset (DIP) since `beginMove`, kept inside the recorded
   * area (or the work area of the display it is dragged onto).
   */
  moveBy(dx: number, dy: number): void {
    const start = this.moveStart;
    if (!start || !this.window || this.window.isDestroyed()) return;
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) return;
    this.place({ x: start.x + dx, bottom: start.bottom + dy });
    const bounds = this.bounds();
    if (!bounds) return;
    // Remember where it actually landed, so a later resize grows from the clamped corner.
    this.place({ x: bounds.x, bottom: bounds.y + bounds.height });
    this.window.setBounds(bounds);
  }

  /**
   * Bring the bubble above other always-on-top windows (Windows orders them by show time).
   * Only a visible one: on macOS `moveTop()` orders a hidden window back on screen.
   */
  raise(): void {
    if (this.isVisible()) this.window?.moveTop();
  }

  /**
   * The window's bounds (global DIP) while the bubble is on screen, else null: what the
   * recording captured, for the take's recorded bubble position.
   */
  visibleBounds(): Rect | null {
    return this.isVisible() ? (this.window?.getBounds() ?? null) : null;
  }

  /**
   * Where the bubble sits while it is on screen or parked (global DIP), else null: a take whose
   * camera was off at its end records where the bubble was before it was turned off.
   */
  placedBounds(): Rect | null {
    if (this.parked && this.window && !this.window.isDestroyed()) return this.window.getBounds();
    return this.visibleBounds();
  }

  /** True while the bubble has an active (non-destroyed) window and is visible. */
  isVisible(): boolean {
    return Boolean(this.window && !this.window.isDestroyed() && this.window.isVisible());
  }

  /**
   * Temporarily hide the bubble without releasing the camera device — used
   * while a screenshot region-select is on screen (the bubble sits above
   * everything, so it would otherwise land in the shot). Call `show()` to
   * bring it back; the device stays held the whole time, unlike `destroy()`.
   */
  hide(): void {
    this.window?.hide();
  }

  /**
   * The camera was turned off during a take that records a webcam file: hide the window and
   * keep it, with its protection, so `show()` brings back the same native window, the one the
   * running screen capture leaves out. Its renderer releases the camera itself (it follows the
   * Camera toggle), so the in-use light goes off. No window: nothing to park.
   */
  park(): void {
    if (!this.window || this.window.isDestroyed()) return;
    this.parked = true;
    this.window.hide();
  }

  /**
   * Destroy the window and create a new one where it was, its protection decided again by
   * `protect` (the webcam file ended mid-take: a new window is what a running capture is known
   * to record). Shown at once unless `show` is false (hidden for a screenshot: the later
   * `show()` brings it back, at the same place). No window: nothing to replace.
   */
  replace(show = true): void {
    if (!this.window || this.window.isDestroyed()) return;
    const { x, y, height } = this.window.getBounds();
    this.place({ x, bottom: y + height });
    this.destroy();
    if (show) this.show();
  }

  /** True while a window exists and is content-protected (left out of the screen capture). */
  isProtected(): boolean {
    return this.protectedNow && Boolean(this.window && !this.window.isDestroyed());
  }

  /** True while a window is parked (hidden by a camera turned off mid-take). */
  isParked(): boolean {
    return this.parked && Boolean(this.window && !this.window.isDestroyed());
  }

  /**
   * Destroy the bubble window. Outside a take we never just `hide()` it:
   * the renderer holds the camera via getUserMedia, so the window must be torn
   * down to release the device (and turn the macOS green in-use light off).
   */
  destroy(): void {
    this.parked = false;
    if (this.window && !this.window.isDestroyed()) this.window.destroy();
    this.window = null;
  }

  /** Quit: `destroy()`, and no window is created again. */
  dispose(): void {
    this.disposed = true;
    this.destroy();
  }

  private fits(): boolean {
    return (
      this.anchor === null ||
      bubbleBoundsInArea(this.anchor, this.currentSize(), undefined, this.shape()) !== null
    );
  }

  private currentSize(): number {
    return this.previewSize ?? this.size();
  }

  private placed(): BubbleCorner | null {
    return this.anchor ? this.placedInArea : this.placedOnDisplay;
  }

  private place(corner: BubbleCorner): void {
    if (this.anchor) this.placedInArea = corner;
    else this.placedOnDisplay = corner;
  }

  /**
   * Inside the recorded area when there is one; otherwise the work area of the display the
   * bubble was dropped on (or the active one, clear of the bar). At the container's
   * bottom-left corner until the user moves it. `null` only when an area cannot hold even
   * the smallest bubble.
   */
  private bounds(): Rect | null {
    const placed = this.placed();
    const container =
      this.anchor ??
      screen.getDisplayNearestPoint(
        placed ? { x: placed.x, y: placed.bottom } : screen.getCursorScreenPoint(),
      ).workArea;
    const corner = bubbleBoundsInArea(container, this.currentSize(), undefined, this.shape());
    if (!corner || !placed) return corner;
    return bubbleBoundsAt(container, corner, placed);
  }

  private position(): void {
    if (!this.window) return;
    const bounds = this.bounds();
    if (bounds) this.window.setBounds(bounds);
  }
}
