import type { Rectangle } from "electron";
import {
  isCaptureIntent,
  isCaptureMode,
  type CaptureIntent,
  type CaptureMode,
  type CaptureResult,
  type CapturePolicy,
  type CaptureToastPayload,
  type CaptureWorkspace,
  type RecordingRatio,
  type SavedScreenshotRef,
} from "@shared/types/screenshot-capture";
import type { ScreenshotAfterCapture, ScreenshotCopyMode } from "@shared/types";
import type { ScreenshotCapturedProperties } from "@shared/analytics";
import { screenshotTitle } from "@shared/screenshot-title";
import { decideAfterCapture } from "./after-capture-policy";
import { clearLastQuietCapture, keepLastQuietCapture } from "./last-quiet-capture";
import type { OverlayPort } from "./overlay-port";
import type {
  ProviderResult,
  RecordingCaptureTarget,
  ScreenshotCaptureProvider,
} from "./screenshot-capture";

/**
 * How a capture ended, for `afterCapture`: `editor` (the renderer is about to show the
 * editor and reveals the window itself), `quiet` (main saved and optionally copied; the main
 * window stays hidden), `cancelled` (nothing was captured: Esc,
 * an unsupported answer or a throw; the window comes back where it was), `recording` (the
 * overlay started a recording: the countdown runs on the chosen region and the window stays
 * out of sight, as it does for the whole take), `handedOver` (a newer capture's pick is open:
 * restore nothing, the newest capture inherits the restore and runs it with its own ending).
 */
export type CaptureEnding = "editor" | "quiet" | "cancelled" | "recording" | "handedOver";

/**
 * Window orchestration around a capture, owned by main (which holds the windows).
 * The overlay floats above everything, so the app must get OUT of the way during a
 * capture instead of coming to the front. Production: `createCaptureWindowHooks`.
 */
export interface CaptureWindowHooks {
  /** Hide the app so it isn't in the shot. Remembers prior visibility. */
  beforeCapture(): void;
  /** After the overlay closes, with how the capture ended. */
  afterCapture(ending: CaptureEnding): void;
  /** Bring the app to the front (the renderer calls this once it shows the editor). */
  reveal(): void;
}

interface CaptureHandlerDeps {
  platform: NodeJS.Platform;
  provider: ScreenshotCaptureProvider;
  overlay: OverlayPort;
  windows: CaptureWindowHooks;
  /** PNG pixel size; injected so the handler needs no Electron import. */
  measure(png: Buffer): { width: number; height: number };
  /** Number of connected displays, for the analytics event. */
  displayCount(): number;
  /** Receives one `screenshot_captured` payload per answered request (no pixels, no geometry). */
  track(event: ScreenshotCapturedProperties): void;
  /**
   * Make `mode` the current screenshot mode (`AppSettings.screenshotMode`). Called only for
   * a captured result, with the mode the overlay answered in: switching mode on the overlay
   * and then cancelling (Esc) leaves the previous mode untouched (spec failure 10).
   */
  rememberMode(mode: CaptureMode): void;
  /**
   * The effective copy preference of the active workspace. Read ONCE, when the capture starts, and
   * bound to it as its policy (features/workspace-setting-overrides): a switch or a Settings edit
   * while the overlay is open changes nothing about this capture.
   */
  settings(): { copy: ScreenshotCopyMode; afterCapture?: ScreenshotAfterCapture };
  /**
   * The vault write the `screenshot:save` handler uses (`manual: false`); resolves the new
   * item. `workspaceId` is the workspace the capture started in: the write is refused if
   * that is no longer the active one, or if its folder is not connected.
   */
  saveToVault(png: Buffer, title: string, workspaceId?: string): Promise<SavedScreenshotRef>;
  /**
   * The active workspace, read once when the capture starts (features/workspaces): the
   * retained bytes, the toast and its Save carry it. Optional for handlers built without it.
   */
  workspace?(): CaptureWorkspace;
  /** `clipboard.writeImage` of the PNG. */
  copyToClipboard(png: Buffer): void;
  /** Data URL of the PNG, at most `PREVIEW_THUMBNAIL_MAX_SIDE` px on its longest side, for the card. */
  thumbnail(png: Buffer): string;
  /**
   * Seam for the capture toast (ticket 06): called once after each quiet capture.
   * `displayId` is the display this capture's own pick answered on (the recording target's
   * during a take), or null when no overlay answered (the instant capture). It travels with
   * the capture because the next pick may answer before this capture's toast is shown.
   * Default no-op, so quiet capture works without a toast window.
   */
  onQuietCapture?(payload: CaptureToastPayload, displayId: number | null): void;
  /**
   * The user chose what to record on the overlay (desktop/recording-pipeline): Record (`start`) or
   * Use selection. Main sets the recording target and, for Record, starts the take. Optional, so a
   * handler built without recording support simply ignores the answer.
   */
  onRecordTarget?(target: RecordTarget): void;
  /**
   * True while a take is active or pending AND screenshots during a take are allowed
   * (`capture-while-recording`, NIW2-688). Read ONCE as the capture starts. Such a capture
   * never opens the editor: the shot lands in the vault, the copy setting still applies, and
   * the toast shows a "Screenshot taken" notice. Absent: never (today's behaviour).
   */
  duringTake?(): boolean;
  recordingTarget?(): Promise<RecordingCaptureTarget | null>;
}

/** A recording target chosen on the overlay: display-relative DIP, `null` for all of it. */
export interface RecordTarget {
  displayId: number;
  rect: Rectangle | null;
  start: boolean;
  /** The ratio the Frame box was locked to; stored with the take's capture metadata. */
  ratio?: RecordingRatio;
  /** The overlay already ran the countdown: main and the recorder must not count again. */
  countdownDone?: true;
}

function assertCaptureMode(value: unknown): CaptureMode {
  if (!isCaptureMode(value)) {
    throw new Error(`screenshot capture: unknown mode ${JSON.stringify(value)}`);
  }
  return value;
}

function assertCaptureIntent(value: unknown): CaptureIntent {
  if (value === undefined) return "capture";
  if (!isCaptureIntent(value)) {
    throw new Error(`screenshot capture: unknown intent ${JSON.stringify(value)}`);
  }
  return value;
}

function assertInsert(value: unknown): boolean {
  if (value === undefined) return false;
  if (typeof value !== "boolean") {
    throw new Error(`screenshot capture: unknown insert ${JSON.stringify(value)}`);
  }
  return value;
}

/** Builds the `screenshot:capture` handler: validates, guards re-entrancy, answers a typed result. */
export function createCaptureHandler(
  deps: CaptureHandlerDeps,
): (
  request: { mode?: unknown; intent?: unknown; insert?: unknown } | undefined,
) => Promise<CaptureResult> {
  // Re-entrancy guard: a second pick while one is open would stack overlays. Answer
  // `cancelled` without touching the first one. It covers the pick and the grab only: once
  // the provider returns, the overlay is gone and the next press may open its own, even
  // while this capture is still saving (NIW2-878).
  // A token per capture, not a boolean: a capture that finishes while the next one's pick is
  // open must not release that pick's guard.
  let picking: object | null = null;
  // What a capture does after its pick (save, copy, toast, `afterCapture`), as one promise
  // per capture. The next capture's hide step (not its pick) waits for it: both share the
  // hidden-window state, the toast and the camera bubble. Null when nothing is finishing.
  let finishing: Promise<void> | null = null;
  // A capture that finishes while a newer pick is open must not put the windows, the take's
  // Esc or the camera bubble back over that overlay: it ends `handedOver` and the newest
  // capture owes the restore, once, in its own `afterCapture` (even if it hid nothing). The
  // owed restore carries how the handed-over capture ended, so a newest capture that took
  // nothing (a cancelled pick) ends the way that one did: after a quiet capture the main
  // window stays hidden, as it does when no press overlapped. Null when nothing is owed.
  let restoreOwed: Exclude<CaptureEnding, "handedOver"> | null = null;

  return async (request) => {
    const mode = assertCaptureMode(request?.mode);
    const intent = assertCaptureIntent(request?.intent);
    const insert = assertInsert(request?.insert);
    const report = (
      outcome: ScreenshotCapturedProperties["outcome"],
      after?: "editor" | "quiet",
      picked?: CaptureMode,
    ): void => {
      try {
        deps.track({
          // The mode the user ended in (the pill may have changed the requested one).
          mode: picked ?? mode,
          platform: deps.platform,
          displays: deps.displayCount(),
          outcome,
          ...(after ? { after } : {}),
        });
      } catch (error) {
        // Analytics must never change what the user sees.
        console.error("screenshot analytics failed", error);
      }
    };
    // Answer before touching any window: an unsupported mode must not hide the app.
    if (!deps.provider.supports(mode)) {
      report("unsupported");
      return { kind: "unsupported", mode, platform: deps.platform };
    }
    if (picking) return { kind: "cancelled" };
    // An insert belongs to the open editor, which is not reachable during a take.
    if (insert && readDuringTake(deps)) return { kind: "cancelled" };
    const token = {};
    picking = token;
    const release = (): void => {
      if (picking === token) picking = null;
    };
    const after = finishing;
    let finished!: () => void;
    const mine = new Promise<void>((resolve) => (finished = resolve));
    finishing = mine;
    // A new capture frees the previous quiet capture's bytes. An insert does not replace it
    // (it never reaches the toast), so the toast's Save retry keeps its shot. Behind a
    // capture that is still saving, this waits for it (see `hide`).
    const clearKept = (): void => {
      if (!insert) clearLastQuietCapture();
    };
    if (!after) clearKept();
    const workspace = readWorkspace(deps);
    // An insert never reads the capture policy: nothing is saved, copied or toasted.
    const policy = insert ? null : readPolicy(deps, workspace);
    const duringTake = readDuringTake(deps);
    // This capture's `beforeCapture` (with the clear above): set once it ran or is waiting.
    // Null while a capture behind a saving one has hidden nothing yet.
    let hooksReady: Promise<void> | null = null;
    const hide = (): Promise<void> => {
      hooksReady ??= after!.then(() => {
        clearKept();
        deps.windows.beforeCapture();
      });
      hooksReady.catch(() => {});
      return hooksReady;
    };
    // The display this capture's own pick answered on, for its toast (see `onQuietCapture`).
    let pickedDisplayId: number | null = null;
    let result: ProviderResult = { kind: "cancelled" };
    let answer: CaptureResult = { kind: "cancelled" };
    let failed = false;
    // Set once a Record answer was handed to main without a throw: the take is starting.
    let recordStarted = false;
    try {
      // Inside the try: a throw while hiding windows must still release the guard.
      let overlay: OverlayPort = {
        ...deps.overlay,
        pick: async (...args) => {
          const picked = await deps.overlay.pick(...args);
          pickedDisplayId = picked.kind === "cancelled" ? null : picked.displayId;
          return picked;
        },
      };
      if (after) {
        // The previous capture is still saving. The overlay opens now, but this capture's
        // windows are hidden (which also dismisses the previous toast) only when its shot is
        // about to be taken, and then only after the previous capture has finished.
        overlay = {
          ...overlay,
          hideAll: async () => {
            await hide();
            return deps.overlay.hideAll();
          },
        };
      } else {
        hooksReady = Promise.resolve();
        deps.windows.beforeCapture();
      }
      const recordingTarget = duringTake ? await deps.recordingTarget?.() : undefined;
      if (recordingTarget) pickedDisplayId = recordingTarget.displayId;
      // A take shot opens no overlay, so nothing would call `overlay.hideAll()` and the
      // deferred `beforeCapture` would run after `screencapture`. Run it now, behind the
      // previous capture; `hide` is memoized, so the later call below is a no-op.
      if (after && recordingTarget) await hide();
      // Never open a selector over a take, even if its source can no longer be resolved.
      try {
        result =
          duringTake && !recordingTarget
            ? { kind: "cancelled" }
            : await deps.provider.capture({
                mode,
                overlay,
                intent,
                ...(recordingTarget ? { recordingTarget } : {}),
              });
      } finally {
        // The pick has ended (or never opened): a new press may open its own now.
        release();
      }
      // A shot or a recording target belongs after the previous capture; a cancel hid nothing.
      if (after && (result.kind === "captured" || result.kind === "record")) await hide();
      if (result.kind === "captured") {
        // Before the policy: a quiet save that fails and falls back to the editor still
        // remembers the mode the user captured in.
        // The instant shortcut is an exception: it never becomes the current mode.
        if (!duringTake && intent !== "instant") remember(deps, result.mode);
        answer = await finish(deps, result, workspace, policy, duringTake, insert, pickedDisplayId);
      } else if (result.kind === "record" && insert) {
        // The overlay's Record switch, from the editor's Add image: an insert only adds a
        // picture, so it never starts a recording. Answered as a cancel.
      } else if (result.kind === "record") {
        // A recording target, not a screenshot: no save, no mode memory, no analytics here.
        const { displayId, rect, start, ratio, countdownDone } = result;
        try {
          deps.onRecordTarget?.({
            displayId,
            rect,
            start,
            ...(ratio ? { ratio } : {}),
            ...(countdownDone ? { countdownDone } : {}),
          });
          recordStarted = start && deps.onRecordTarget !== undefined;
        } catch (error) {
          console.error("recording target could not be applied", error);
        }
      } else if (result.kind === "unsupported") {
        answer = { kind: "unsupported", mode: result.mode, platform: deps.platform };
      }
    } catch (error) {
      // The renderer has no catch around this call: answer cancelled instead of throwing.
      console.error("screenshot capture failed", error);
      failed = true;
      answer = { kind: "cancelled" };
    } finally {
      release();
      // Only the editor path reveals the window itself; cancel restores it here; quiet keeps it hidden.
      try {
        // Never before this capture's own `beforeCapture`; none ran when it hid nothing.
        await after;
        if (hooksReady || restoreOwed) {
          await hooksReady?.catch(() => {});
          const own: Exclude<CaptureEnding, "handedOver"> =
            answer.kind === "captured" ? answer.after : recordStarted ? "recording" : "cancelled";
          // Took nothing: it ends as the capture it inherited the restore from did, if any.
          const ending = own === "cancelled" && restoreOwed ? restoreOwed : own;
          // A newer capture started while this one was finishing: its pick is open now.
          // The handed-over ending still lets the toast show (it restores nothing).
          const handOver = finishing !== mine;
          restoreOwed = handOver ? ending : null;
          deps.windows.afterCapture(handOver ? "handedOver" : ending);
        }
      } finally {
        if (finishing === mine) finishing = null;
        finished();
      }
    }
    // Choosing a recording target is not a screenshot outcome, and an insert adds an image
    // to the open editor: counting it would inflate the "captured, opened the editor" numbers.
    // A failed insert is still reported, so a broken insert path shows up as failures.
    if (result.kind === "record" || (insert && !failed)) return answer;
    // A throw answers `cancelled` to the renderer but is a failure for the owner's numbers.
    report(
      failed ? "failed" : result.kind,
      answer.kind === "captured" ? answer.after : undefined,
      result.kind === "captured" ? result.mode : undefined,
    );
    return answer;
  };
}

function readDuringTake(deps: CaptureHandlerDeps): boolean {
  try {
    return deps.duringTake?.() ?? false;
  } catch (error) {
    console.error("screenshot capture: take state unknown", error);
    return false;
  }
}

function readWorkspace(deps: CaptureHandlerDeps): CaptureWorkspace | null {
  try {
    return deps.workspace?.() ?? null;
  } catch (error) {
    console.error("screenshot capture: active workspace unknown", error);
    return null;
  }
}

/**
 * The settings this capture starts with. A throw leaves no policy and the capture falls back to
 * the editor (`finish`), where nothing is copied behind the user's back.
 */
function readPolicy(
  deps: CaptureHandlerDeps,
  workspace: CaptureWorkspace | null,
): CapturePolicy | null {
  try {
    const settings = deps.settings();
    return {
      workspaceId: workspace?.id ?? null,
      screenshotCopy: settings.copy,
      ...(settings.afterCapture ? { screenshotAfterCapture: settings.afterCapture } : {}),
    };
  } catch (error) {
    console.error("screenshot capture: settings unknown", error);
    return null;
  }
}

/** Remembering the mode is a convenience: a throw never blocks the shot from reaching the user. */
function remember(deps: CaptureHandlerDeps, mode: CaptureMode): void {
  try {
    deps.rememberMode(mode);
  } catch (error) {
    console.error("screenshot mode could not be remembered", error);
  }
}

type Captured = Extract<ProviderResult, { kind: "captured" }>;

/**
 * Saves a captured shot, applies the after-capture policy and builds the renderer's
 * answer. Every capture lands in the vault; only a failed save hands the bytes over.
 */
async function finish(
  deps: CaptureHandlerDeps,
  shot: Captured,
  workspace: CaptureWorkspace | null,
  policy: CapturePolicy | null,
  duringTake: boolean,
  insert: boolean,
  pickedDisplayId: number | null,
): Promise<CaptureResult> {
  const { png } = shot;
  const { width, height } = deps.measure(png);
  if (insert) {
    // For the open editor's canvas: the bytes go back as they are, whatever the policy says.
    return {
      kind: "captured",
      after: "editor",
      png: png.buffer.slice(png.byteOffset, png.byteOffset + png.byteLength) as ArrayBuffer,
      width,
      height,
      mode: shot.mode,
      saved: null,
      copied: false,
      policy: null,
    };
  }
  const answer = (
    after: "editor" | "quiet",
    saved: SavedScreenshotRef | null,
    copied: boolean,
  ): CaptureResult => ({
    kind: "captured",
    after,
    // The bytes cross IPC only for the in-memory editor (a failed save); a vault item
    // is opened by its id. Buffer → ArrayBuffer slice for structured-clone.
    png:
      after === "editor" && !saved
        ? (png.buffer.slice(png.byteOffset, png.byteOffset + png.byteLength) as ArrayBuffer)
        : new ArrayBuffer(0),
    width,
    height,
    mode: shot.mode,
    saved,
    copied,
    policy,
  });
  // The in-memory editor runs its own auto actions, so main copies nothing for it.
  // During a take the editor never opens (its window is hidden and would reappear inside the
  // recording): a shot that could not be saved or copied stays in the toast, whose Save retries.
  const toEditor = (): CaptureResult => answer("editor", null, false);
  const fallback = (): CaptureResult => (duringTake ? holdForToast() : toEditor());
  const holdForToast = (): CaptureResult => {
    if (!policy) return answer("quiet", null, false);
    keepLastQuietCapture({
      png,
      width,
      height,
      mode: shot.mode,
      workspaceId: workspace?.id ?? null,
      policy,
    });
    notifyQuiet(null, false);
    return answer("quiet", null, false);
  };
  const notifyQuiet = (saved: SavedScreenshotRef | null, copied: boolean): void => {
    try {
      const confirmation = shot.action === "copy" && copied && saved !== null;
      deps.onQuietCapture?.(
        {
          // During a take the notice wins: it tells the user the shot was taken.
          ...(duringTake
            ? { presentation: "taken" as const }
            : confirmation
              ? { presentation: "copied" as const }
              : {}),
          thumbnail: deps.thumbnail(png),
          width,
          height,
          mode: shot.mode,
          saved,
          copied,
          workspace,
          policy,
        },
        pickedDisplayId,
      );
    } catch (error) {
      // A broken toast must never turn a finished capture into an error.
      console.error("screenshot capture toast failed", error);
    }
  };

  // No policy (the settings could not be read when the capture started): the editor opens, and
  // copies nothing on its own.
  if (!policy) return fallback();
  const decided = decideAfterCapture(
    shot.action,
    policy.screenshotCopy,
    policy.screenshotAfterCapture,
  );
  // The copy setting still applies during a take; only the editor is ruled out.
  const decision = duringTake ? { ...decided, open: "quiet" as const } : decided;

  let saved: SavedScreenshotRef | null = null;
  try {
    saved = await deps.saveToVault(png, screenshotTitle(), workspace?.id);
  } catch (error) {
    console.error("screenshot save failed", error);
  }
  // The editor opens the bytes in memory instead, where Save can retry.
  if (decision.open === "editor" && !saved) return fallback();

  let copied = false;
  if (decision.copy) {
    try {
      deps.copyToClipboard(png);
      copied = true;
    } catch (error) {
      console.error("screenshot copy failed", error);
    }
  }
  if (decision.open === "editor") return answer("editor", saved, copied);

  // Nothing landed anywhere: opening the editor is better than losing the shot.
  if (!saved && !copied) return fallback();

  // Copy-only (the save failed): Annotate has no vault item to open, so main keeps the bytes.
  if (!saved) {
    keepLastQuietCapture({
      png,
      width,
      height,
      mode: shot.mode,
      workspaceId: workspace?.id ?? null,
      policy,
    });
  }
  notifyQuiet(saved, copied);
  return answer("quiet", saved, copied);
}
