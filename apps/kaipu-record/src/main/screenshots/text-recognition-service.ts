import { app } from "electron";
import type { TextRecognizer } from "@kaipu/domain/schemas";
import { flagDefault, isReleaseFlag } from "@shared/analytics";
import { launchAdminMode } from "../admin-mode";
import { activeFlagOverrides } from "../flag-overrides";
import { createTextRecognizer, textRecognitionHelperPath } from "./text-recognition";
import { parseTextRecognitionOverride } from "./text-recognition/dev-override";
import { killAllTextRecognitionHelpers } from "./text-recognition/helper-process";
import {
  fileHelperPresent,
  TextRecognitionWarmUp,
  WARM_UP_IDLE_DELAY_MS,
  withWarmUpGate,
} from "./text-recognition/warm-up";

/** After shutdown a recognizer answers "unavailable" and starts no helper: queued work must not outlive the quit. */
function closable(recognizer: TextRecognizer, isClosed: () => boolean): TextRecognizer {
  return {
    recognize: async (png) => (isClosed() ? "unavailable" : recognizer.recognize(png)),
  };
}

interface TextRecognitionService {
  /** What the editor's IPC uses: it waits for a running warm-up (never two cold helpers). */
  recognizer: TextRecognizer;
  warmUp: TextRecognitionWarmUp;
  /** Set by `shutdownTextRecognitionService`; this service starts no helper after it. */
  closed: boolean;
}

let service: TextRecognitionService | null = null;
let warmUpTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * Runs recognitions one at a time, in arrival order. Each one spawns a helper that holds a
 * Vision model, so a burst of screenshots must not start a burst of processes. A failed
 * request never blocks the ones behind it.
 */
function serialized(recognizer: TextRecognizer, isClosed: () => boolean): TextRecognizer {
  let tail: Promise<unknown> = Promise.resolve();
  return {
    recognize(png) {
      const next = tail.then(() => (isClosed() ? "unavailable" : recognizer.recognize(png)));
      tail = next.catch(() => {});
      return next;
    },
  };
}

/** One recognizer and one warm-up per process, so the gate sees every request. */
export function getTextRecognitionService(): TextRecognitionService {
  if (service) return service;
  const appPath = app.isPackaged ? undefined : app.getAppPath();
  const isClosed = () => current.closed;
  const raw = closable(
    createTextRecognizer({
      resourcesPath: process.resourcesPath,
      appPath,
      isPackaged: app.isPackaged,
    }),
    isClosed,
  );
  const helperPath = textRecognitionHelperPath(process.resourcesPath, appPath);
  const warmUp = new TextRecognitionWarmUp({
    recognizer: raw,
    platform: process.platform,
    helperPresent: fileHelperPresent(helperPath),
    devOverrideActive:
      parseTextRecognitionOverride(process.env.KAIPU_TEXT_RECOGNITION, {
        isPackaged: app.isPackaged,
      }).override !== null,
    scheduleIdle: (run) => {
      warmUpTimer = setTimeout(() => {
        warmUpTimer = null;
        run();
      }, WARM_UP_IDLE_DELAY_MS);
      warmUpTimer.unref();
    },
  });
  const current: TextRecognitionService = {
    recognizer: serialized(withWarmUpGate(raw, warmUp), isClosed),
    warmUp,
    closed: false,
  };
  service = current;
  return current;
}

/** On quit: cancels the pending warm-up, ends any running helper and drops the service. */
export function shutdownTextRecognitionService(): void {
  if (warmUpTimer) clearTimeout(warmUpTimer);
  warmUpTimer = null;
  if (service) service.closed = true;
  killAllTextRecognitionHelpers();
  service = null;
}

/** The renderer's last report; `null` until it reports. Kept so clearing an override restores it. */
let lastReported: boolean | null = null;

/**
 * The effective `image-text` state: a local override, else the renderer's report, else the
 * platform default (Admin mode elevates it where the flag is still a release flag).
 */
export function resolveImageTextEnabled(input: {
  platform: NodeJS.Platform;
  override: boolean | undefined;
  reported: boolean | null;
  adminMode?: boolean;
}): boolean {
  const fallback =
    input.adminMode && isReleaseFlag("image-text", input.platform)
      ? true
      : flagDefault("image-text", input.platform);
  return input.override ?? input.reported ?? fallback;
}

function effectiveImageText(override: boolean | undefined): boolean {
  return resolveImageTextEnabled({
    platform: process.platform,
    override,
    reported: lastReported,
    adminMode: launchAdminMode(),
  });
}

/**
 * Starts the background warm-up (call after `app.whenReady`). It starts from the local
 * `KAIPU_FLAG_OVERRIDES` pin, else the platform default (and Admin mode), until the renderer
 * reports.
 */
export function startTextRecognitionWarmUp(): void {
  const { warmUp } = getTextRecognitionService();
  warmUp.start();
  warmUp.setEnabled(effectiveImageText(activeFlagOverrides()["image-text"]));
}

/**
 * The renderer's resolved `image-text` flag; a local override wins over it. While a pin is
 * active the renderer reports the pinned value back (`useFlag` returns the post-override
 * value), so that echo is kept only when nothing has been reported yet (a pin held from
 * launch); otherwise it would replace the real state that clearing the pin must restore.
 */
export function reportImageTextFlag(enabled: boolean): void {
  if (activeFlagOverrides()["image-text"] === undefined || lastReported === null) {
    lastReported = enabled;
  }
  getTextRecognitionService().warmUp.setEnabled(
    effectiveImageText(activeFlagOverrides()["image-text"]),
  );
}

/**
 * The Developer page pinned `image-text` (`true`/`false`) or cleared it (`undefined`). Pinning
 * `true` starts the warm-up if it has not run yet; `false` only stops a later start (a warm-up
 * that began keeps going). A cleared pin restores the renderer's last report, or the default.
 */
export function applyImageTextOverride(override: boolean | undefined): void {
  getTextRecognitionService().warmUp.setEnabled(effectiveImageText(override));
}
