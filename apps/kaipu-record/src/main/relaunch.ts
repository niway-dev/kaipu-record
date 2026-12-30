import { spawn } from "node:child_process";

/**
 * "Restart now" must not skip the quit guards (a recording or an export in progress asks to be
 * stopped first), and a quit the user cancels must not leave a relaunch behind. So the request is
 * only a flag: `will-quit`, which fires once every window closed, calls `relaunchIfRequested`, and
 * every guard that can be answered Cancel (two in `before-quit`, two on the main window's close)
 * calls `cancelRelaunchRequest`.
 */
let requested = false;
let undo: (() => void) | null = null;

/** `onCancel` takes back what the caller changed for the restart, if the person keeps the app. */
export function requestRelaunchOnQuit(onCancel?: () => void): void {
  requested = true;
  // A later request with nothing of its own to undo must not drop the earlier one's.
  undo = onCancel ?? undo;
}

export function cancelRelaunchRequest(): void {
  const takeBack = requested ? undo : null;
  requested = false;
  undo = null;
  takeBack?.();
}

export interface RestartableApp {
  isPackaged: boolean;
  relaunch(options: { args: string[] }): void;
  releaseSingleInstanceLock(): void;
}

/**
 * Start the app again once this process ends. An AppImage unmounts its files on exit and its
 * runtime takes `app.relaunch`'s child down with it, so the .AppImage is started again in a session
 * of its own, after giving up the lock the new copy asks for. `APPIMAGE` counts only in a packaged
 * app: a dev run started from another AppImage (an editor) inherits that one's.
 */
export function startAppAgain(
  app: RestartableApp,
  args: string[] = process.argv.slice(1),
  appImage: string | undefined = process.env["APPIMAGE"],
  spawnDetached: typeof spawn = spawn,
): void {
  if (!app.isPackaged || !appImage) {
    app.relaunch({ args });
    return;
  }
  app.releaseSingleInstanceLock();
  if (!startDetached(spawnDetached, appImage, args)) app.relaunch({ args });
}

/**
 * False when the file did not start. A failed spawn has no pid as soon as it returns; its 'error'
 * event comes later, maybe after this process is gone, and unheard it would be uncaught.
 */
function startDetached(spawnDetached: typeof spawn, file: string, args: string[]): boolean {
  try {
    const child = spawnDetached(file, args, { detached: true, stdio: "ignore" });
    child.on("error", (error) => console.error("app.relaunch.appimage_failed", error));
    child.unref();
    if (child.pid !== undefined) return true;
    console.error("app.relaunch.appimage_not_started");
  } catch (error) {
    console.error("app.relaunch.appimage_failed", error);
  }
  return false;
}

/** Runs `relaunch` (`startAppAgain`) when a restart was requested. */
export function relaunchIfRequested(relaunch: () => void): void {
  if (!requested) return;
  requested = false;
  undo = null;
  relaunch();
}

/**
 * The quit deadline ends the process with `app.exit`, which skips `will-quit`. The guards had
 * passed by then, so a pending "Restart now" still restarts before the process exits.
 */
export function exitRelaunchingIfRequested(relaunch: () => void, exit: () => void): void {
  relaunchIfRequested(relaunch);
  exit();
}
