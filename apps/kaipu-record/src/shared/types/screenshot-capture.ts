/**
 * Screenshot capture contract shared by main, preload and renderer.
 *
 * Preload-reachable: literals and types only, never a value import from a
 * workspace package.
 */

import type { WindowOriginOffset } from "../capture-geometry";
import type { ScreenshotAfterCapture, ScreenshotCopyMode } from "./ipc";

export const CAPTURE_MODES = ["frame", "window", "screen"] as const; // pill order = keys 1-3
export type CaptureMode = (typeof CAPTURE_MODES)[number];

export function isCaptureMode(value: unknown): value is CaptureMode {
  return (CAPTURE_MODES as readonly unknown[]).includes(value);
}

/**
 * Owner decision 2026-10-18: Window mode is buggy and stays off until fixed; flip to true
 * to re-enable. The contract below (`CAPTURE_MODES`, the `window` answer, `ListedWindow`)
 * is unchanged: only what the user can reach derives from `ENABLED_CAPTURE_MODES`.
 */
export const WINDOW_MODE_ENABLED = false as const;

/** The modes a user can reach, in pill order (keys 1..n). */
export const ENABLED_CAPTURE_MODES: readonly CaptureMode[] = CAPTURE_MODES.filter(
  (mode) => mode !== "window" || WINDOW_MODE_ENABLED,
);

/** True for a mode that exists and is currently reachable. */
export function isEnabledCaptureMode(
  value: unknown,
  enabledModes: readonly CaptureMode[] = ENABLED_CAPTURE_MODES,
): value is CaptureMode {
  return isCaptureMode(value) && enabledModes.includes(value);
}

/** A stored or requested mode that may be disabled now, mapped to Frame when it is. */
export function toEnabledCaptureMode(
  value: unknown,
  enabledModes: readonly CaptureMode[] = ENABLED_CAPTURE_MODES,
): CaptureMode {
  return isEnabledCaptureMode(value, enabledModes) ? value : "frame";
}

/**
 * Why the overlay opened: to take a screenshot (`capture`, every entry point until now) or
 * to choose what to record (`record`: every recording selector, opened by `triggerRecordSelector`
 * from the Start recording shortcut, the Record page and the tray's Record items). The intent only changes
 * which action Enter fires and which frame memory the overlay uses; both bars offer both.
 *
 * `instant` (the `captureInstant` shortcut) is the exception: no overlay opens at all. The
 * display under the cursor is grabbed once the app is out of the shot (a short settle, so not
 * literally at the keypress), so a menu or state that lasts a moment is likely still there.
 * During a take with "capture while recording" on it grabs the recorded area, like any
 * capture. It never changes the stored mode, and the overlay's own intent IPC does not accept it.
 */
export const CAPTURE_INTENTS = ["capture", "record", "instant"] as const;
export type CaptureIntent = (typeof CAPTURE_INTENTS)[number];

export function isCaptureIntent(value: unknown): value is CaptureIntent {
  return (CAPTURE_INTENTS as readonly unknown[]).includes(value);
}

/** Payload of every channel that asks for a capture (invoke, hotkey, panel request). */
export interface CaptureRequestPayload {
  mode: CaptureMode;
  /** Absent means `capture`. */
  intent?: CaptureIntent;
}

/** What main did with a capture: opened the editor path, or finished it without one. */
export type AfterCaptureKind = "editor" | "quiet";

/** A screenshot main wrote to the vault: its vault id and the asset id routes use. */
export interface SavedScreenshotRef {
  id: string;
  assetId: string;
}

/**
 * Main saves every capture before answering. `saved` is the vault item written and
 * `copied` says whether the clipboard got it; `png` is then empty (the bytes never cross
 * IPC), and `after` says whether the renderer opens the editor on `saved` or nothing.
 * Only a save that failed carries the bytes: `after: "editor"` with `saved: null` opens
 * them in memory, so the shot is never lost.
 */
export type CaptureResult =
  | {
      kind: "captured";
      after: AfterCaptureKind;
      png: ArrayBuffer;
      width: number;
      height: number;
      mode: CaptureMode;
      saved: SavedScreenshotRef | null;
      copied: boolean;
      /**
       * The workspace and copy mode the capture started with. The in-memory editor opened
       * after a failed save takes its auto actions from it and never reads the setting.
       */
      policy: CapturePolicy | null;
    }
  | { kind: "cancelled" }
  | { kind: "unsupported"; mode: CaptureMode; platform: NodeJS.Platform };

/** A DIP rectangle; structurally the same as Electron's `Rectangle`. */
export interface CaptureRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Aspect ratios the Frame box offers when the overlay opens to record (design "Kaipu
 * Record Modes"): `free` draws any rectangle, the others lock width over height.
 */
export const RECORDING_RATIOS = ["free", "16:9", "9:16", "1:1"] as const;
export type RecordingRatio = (typeof RECORDING_RATIOS)[number];

export function isRecordingRatio(value: unknown): value is RecordingRatio {
  return (RECORDING_RATIOS as readonly unknown[]).includes(value);
}

/** Width over height of each locked ratio: the one table the overlay and the metadata read. */
export const RECORDING_RATIO_VALUES: Readonly<Record<Exclude<RecordingRatio, "free">, number>> = {
  "16:9": 16 / 9,
  "9:16": 9 / 16,
  "1:1": 1,
};

/** Width over height for a locked ratio; `null` for Free. */
export function recordingRatioValue(ratio: RecordingRatio): number | null {
  return ratio === "free" ? null : RECORDING_RATIO_VALUES[ratio];
}

/**
 * A remembered recording area for one display: the rectangle (display-relative DIP) and
 * the ratio it was drawn with. `ratio` is optional so areas remembered before ratios
 * existed still load (they read as `free`).
 */
export interface RememberedArea extends CaptureRect {
  ratio?: RecordingRatio;
}

/** A DIP size. */
export interface CaptureSize {
  width: number;
  height: number;
}

/**
 * What the user pressed on the overlay's action bar. `capture` and `copy` take a screenshot;
 * `record` starts recording the selection; `select` makes it the recording target without
 * starting (Enter in the `record` intent), so camera and audio can be set first. Main never
 * captures pixels for `record` or `select` (ADR 0030).
 */
export const CAPTURE_ACTIONS = ["capture", "copy", "record", "select"] as const;
export type CaptureAction = (typeof CAPTURE_ACTIONS)[number];

export function isCaptureAction(value: unknown): value is CaptureAction {
  return (CAPTURE_ACTIONS as readonly unknown[]).includes(value);
}

/** The two actions that choose a recording target instead of taking a screenshot. */
export function isRecordAction(action: CaptureAction): action is "record" | "select" {
  return action === "record" || action === "select";
}

/** One on-screen window as the overlay sees it (display-relative DIP). */
export interface ListedWindow {
  /** macOS CGWindowID or Windows HWND, both as decimal strings. */
  id: string;
  /** Window title, or the owner name when the title is empty. */
  title: string;
  ownerName: string;
  /** The display holding the window's centre. */
  displayId: number;
  /** Display-relative DIP, clamped to that display: what the overlay highlights. */
  rect: CaptureRect;
  /**
   * The whole window's size in DIP, before the clamp: a window spanning two displays is
   * larger than `rect`. The Windows window source is requested at this size, so the shot
   * is not downscaled into the clamped rect.
   */
  fullSize: CaptureSize;
}

/**
 * What the user picked on a capture overlay (renderer → main). `rect` is display-relative
 * DIP, which is the overlay window's own coordinate space: the window covers the display.
 * `mode` is the mode the user ended in, which may differ from the one requested: providers
 * capture by it.
 */
export type OverlayAnswer =
  | {
      kind: "rect";
      mode: "frame";
      action: CaptureAction;
      displayId: number;
      rect: CaptureRect;
      /** Record intent only: the ratio the box was locked to, stored with the take. */
      ratio?: RecordingRatio;
      /** Record action only: the overlay already ran the countdown, so nobody counts again. */
      countdownDone?: true;
    }
  | {
      kind: "display";
      mode: "screen";
      action: CaptureAction;
      displayId: number;
      /** Record action only: the overlay already ran the countdown, so nobody counts again. */
      countdownDone?: true;
    }
  | {
      kind: "window";
      mode: "window";
      action: CaptureAction;
      displayId: number;
      windowId: string;
      /** Main replaces it with its own list's `rect`; the renderer's value is never trusted. */
      rect: CaptureRect;
      /** Filled by main from its own list (`ListedWindow.fullSize`); the renderer omits it. */
      fullSize?: CaptureSize;
    }
  | { kind: "cancelled" };

/**
 * What an overlay sends main: its answer, tagged with the `OverlayState.session` it was
 * showing, so main drops an answer that belongs to an earlier pick of a reused window.
 */
export type TaggedOverlayAnswer = OverlayAnswer & { session?: number };

/**
 * Overlay → main: the Frame box settled on `rect` (display-relative DIP) on `displayId`; a
 * recording box also names the ratio it is locked to. Tagged with the session like an answer.
 */
export interface FrameReport {
  displayId: number;
  rect: CaptureRect;
  ratio?: RecordingRatio;
  session?: number;
  /**
   * Sent right before the overlay's own settings write for a confirmed frame: if Esc lands in
   * main during that write, the close saves nothing more (one write for one close).
   */
  confirming?: true;
}

/**
 * Main → every overlay. `mode`: the mode every overlay renders right now. `hoverDisplayId`:
 * the display the pointer is over, so only that one highlights (Screen). `frameDisplayId`:
 * the one display that shows the Frame box; `null` in every other mode. `windows`: `null`
 * until the lister answers, `[]` when it found none. `cursor`: the pointer in global DIP when
 * main sent this state, present once `windows` has landed, so the Window picker can
 * highlight the window under a pointer that has not moved over it yet.
 */
export interface OverlayState {
  /**
   * The pick this state belongs to. A window is reused by many picks, so the renderer
   * remounts on a new id (nothing of the last pick survives) and tags its answer with it.
   * Absent from older senders.
   */
  session?: number;
  mode: CaptureMode;
  /**
   * Capture or record, as switched by any overlay (P / V or the switch). Main broadcasts it
   * so every display's overlay confirms with the same intent. Absent from older senders.
   */
  intent?: CaptureIntent;
  /**
   * This overlay's display bounds and work area in global DIP as of this pick. They override
   * the `&bounds=` / `&work=` of the URL a spare was loaded with, which can predate a Space
   * change. Absent from older senders.
   */
  bounds?: CaptureRect;
  work?: CaptureRect;
  hoverDisplayId: number | null;
  frameDisplayId: number | null;
  windows: ListedWindow[] | null;
  cursor?: { x: number; y: number };
  /**
   * Where the OS put this overlay's window minus its display's origin, in DIP, measured
   * by main per window. Absent means `{ x: 0, y: 0 }`.
   */
  windowOffset?: WindowOriginOffset;
}

/** Main → toast window. */
export interface CaptureToastPayload {
  /**
   * `taken`: a screenshot made during a take (NIW2-688); the card also says "Screenshot taken".
   * `copied`: successful explicit Copy keeps the image and actions with a brief confirmation
   * timer.
   */
  presentation?: "copied" | "taken";
  /** Data URL, at most PREVIEW_THUMBNAIL_MAX_SIDE px on its longest side. */
  thumbnail: string;
  width: number;
  height: number;
  mode: CaptureMode;
  /** The vault item when the shot was saved. */
  saved: { id: string } | null;
  copied: boolean;
  /** The workspace the capture started in: the toast says "Saved to <name>" (a label only). */
  workspace?: CaptureWorkspace | null;
  /** The settings the capture started with; the toast's Save and Annotate use it. */
  policy?: CapturePolicy | null;
}

/**
 * The settings a screenshot started with (ADR 0034, decision 4): its workspace and the copy
 * mode in force there. It travels with the capture (result, kept bytes, toast, editor source)
 * and nothing re-reads the setting later, so a switch or an edit between the shot and the
 * editor changes nothing about what the editor copies.
 */
export interface CapturePolicy {
  /** Null for a handler built without workspaces (tests). */
  workspaceId: string | null;
  screenshotCopy: ScreenshotCopyMode;
  /** Missing on captures from older senders: use the preview. */
  screenshotAfterCapture?: ScreenshotAfterCapture;
}

/** The workspace a capture is bound to when it starts (ADR 0032, decision 9). */
export interface CaptureWorkspace {
  id: string;
  name: string;
}

/**
 * What the preview card's buttons ask main to do (toast → main, `screenshot:toast-action`):
 * `edit` opens the shot in the editor, `reveal` shows the saved file, `copy` puts the shot on
 * the clipboard, `save` retries a failed vault write, `dismiss` hides the card.
 */
export const CAPTURE_TOAST_ACTIONS = ["edit", "reveal", "copy", "save", "dismiss"] as const;
export type CaptureToastAction = (typeof CAPTURE_TOAST_ACTIONS)[number];

export function isCaptureToastAction(value: unknown): value is CaptureToastAction {
  return (CAPTURE_TOAST_ACTIONS as readonly unknown[]).includes(value);
}

/**
 * Main's auto-hide timer as the card's bar mirrors it (main → toast, `screenshot:toast-timer`):
 * `remainingMs` until the card hides, or `null` while the timer is stopped.
 */
export interface CaptureToastTimer {
  remainingMs: number | null;
}

/**
 * Main → main window (`screenshot:open-saved`): show a saved screenshot, then call
 * `revealAfterCapture()` so the window comes back already on it. `target: "editor"` is
 * `/editor/image/:assetId`, `"library"` is `/library/:assetId`.
 */
export interface OpenSavedScreenshotRequest {
  target: "editor" | "library";
  assetId: string;
}

/**
 * Main → main window (`screenshot:open-quiet-capture`): the bytes of a copy-only quiet
 * capture, handed over once for Annotate. The editor opens them as a `blob` source with
 * `origin: "quiet"`, so it neither saves nor copies them again.
 */
export interface QuietCaptureHandOff {
  png: ArrayBuffer;
  width: number;
  height: number;
  mode: CaptureMode;
}
