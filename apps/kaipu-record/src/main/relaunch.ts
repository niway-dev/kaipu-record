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
  undo = onCancel ?? null;
}

export function cancelRelaunchRequest(): void {
  const takeBack = requested ? undo : null;
  requested = false;
  undo = null;
  takeBack?.();
}

/** Runs `relaunch` (Electron's `app.relaunch`) when a restart was requested. */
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
