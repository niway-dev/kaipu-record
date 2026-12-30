import { registerAppActivation } from "./app-activation";
import { shouldForceXWayland } from "./linux-display-server";
import { registerNativeCaptureTransport } from "./recording/native/ipc";
import {
  CURSOR_CAPTURE_DIAGNOSTIC_FLAG,
  openCursorCaptureDiagnostic,
} from "./diagnostics/cursor-capture";
import {
  app,
  shell,
  clipboard,
  dialog,
  BrowserWindow,
  ipcMain,
  nativeImage,
  Notification,
  screen,
  Tray,
} from "electron";
import { spawn } from "child_process";
import { join } from "path";
import { captureWhileRecordingEnabled } from "./screenshots/capture-while-recording";
import { setActiveFlagOverrides, withFlagOverrides } from "./flag-overrides";
import { registerFlagOverridesIpc } from "./flag-overrides-ipc";
import { loadOpsFlags, setLaunchOpsFlags } from "./ops-flags";
import { isLaunchAdminModeSet, launchAdminMode, setLaunchAdminMode } from "./admin-mode";
import { registerAdminModeIpc } from "./admin-mode-ipc";
import { cancelRelaunchRequest, relaunchIfRequested, requestRelaunchOnQuit } from "./relaunch";
import { serverIdentityStrings } from "@shared/server-context";
import { registerServerIpc } from "./servers/ipc";
import { openServerProfiles } from "./servers/kaipu-cloud";
import { setLaunchServer } from "./servers/launch";
import { computeAdminMode } from "@shared/admin-mode";
import { parseFlagOverrides } from "@shared/flag-overrides";
import { electronApp, optimizer, is } from "@electron-toolkit/utils";
import { IPC_CHANNELS } from "@shared/types";
import icon from "../../resources/icon.png?asset";
import windowsIcon from "../../build/icon.ico?asset";
import { CapturePanelWindow } from "./capture-panel-window";
import { hasTitleBarOverlay, mainWindowChrome, titleBarOverlay } from "./window-chrome";
import { devAppIdentity } from "./app-identity";
import { appShutdown, installAppShutdown } from "./app-shutdown";
import { createMainTranslator } from "@kaipu/i18n/main";
import {
  createTray,
  rebuildTrayMenu,
  setTrayAdmin,
  setTrayCountdown,
  setTrayRecording,
} from "./tray";
import { ROUTES } from "@shared/routes";
import { registerRecordingSourceHandlers } from "./recording-sources";
import { registerPermissionHandlers } from "./permissions";
import {
  broadcastLibraryChanged,
  currentVault,
  initializeVaultTrash,
  registerLibraryVaultHandlers,
} from "./library";
import { SweepApplyQuitGate, type SweepApplyGate } from "./library/sweep-apply-gate";
import { resolveTranscriptionOverride } from "./transcription/dev-override";
import { registerTranscriptionIpc } from "./transcription/transcription-ipc";
import { registerSaveTextFileIpc } from "./save-text-file-ipc";
import type { TranscriptionService } from "./transcription/transcription-service";
import { vaultActivity, type ActivityLease } from "./library/vault-activity";
import {
  cleanupDragCopies,
  cleanupLegacyDragCopies,
  cleanupScratchDragCopies,
} from "./library/drag-copies";
import { registerCloudStorageHandlers, registerCloudTransferHandlers } from "./cloud";
import { CatalogCache } from "./cloud/catalog-cache";
import { registerMediaProtocol, registerMediaScheme } from "./media-protocol";
import {
  recordingBlocksTrash,
  registerRecordingHub,
  type RecordingHubHandle,
} from "./recording/recording-hub";
import { onPageGone } from "./renderer-lifetime";
import { recoverStrandedRecordings } from "./recording/stranded-recordings";
import { proceedWhenRecordingStops } from "./recording/stop-guard";
import { beginRecordTiming, markRecordTiming } from "./recording/record-timing";
import {
  activeWorkspace,
  attachWindowTitle,
  availableWorkspacePaths,
  initWorkspaces,
  scratchStagingFor,
  syncedStagingFor,
  notifyWorkspaceBusyChanged,
  registerWorkspaceHandlers,
  startWorkspaceDirectory,
} from "./workspaces";
import {
  initAutoUpdater,
  getUpdateStatus,
  installDownloadedUpdate,
  checkForUpdatesNow,
} from "./updater/auto-updater";
import {
  registerSettings,
  getDeviceId,
  getAppSettings,
  applyDockPolicy,
  onSettingsChanged,
  onSettingsKeysChanged,
  updateAppSettings,
} from "./infrastructure/settings-store";
import { readStoredAccount, registerAuth } from "./infrastructure/auth-store";
import { signOutRemote } from "./services/auth-client";
import { createBrowserSignInClient } from "./services/browser-sign-in";
import { createDeepLinkRouter } from "./deep-link-router";
import { DEEP_LINK_SCHEME } from "./services/deep-link";
import {
  registerGlobalShortcuts,
  applyGlobalShortcuts,
  getShortcutStatus,
  unregisterGlobalShortcuts,
} from "./shortcuts/global-shortcuts";
import { decideWidgetShortcut, type WidgetShortcutKey } from "./shortcuts/widget-shortcut";
import {
  hideFromAnalytics,
  initMainAnalytics,
  setAnalyticsServerKind,
  setMainAnalyticsEnabled,
  shutdownMainAnalytics,
} from "./services/analytics.service";
import { registerAnalyticsIpc } from "./services/analytics-ipc";
import {
  isCaptureMode,
  isEnabledCaptureMode,
  type CaptureMode,
  type CaptureRequestPayload,
} from "@shared/types/screenshot-capture";
import type { RecordTarget } from "./screenshots/capture-handler";
import {
  cancelCaptureOverlay,
  captureOverlayIntent,
  disposeCaptureOverlay,
  isCaptureOverlayOpen,
  switchCaptureOverlayIntent,
  prewarmCaptureOverlay,
  registerScreenshotHandlers,
  type ScreenshotHandlers,
} from "./screenshots/screenshot-ipc";
import {
  shutdownTextRecognitionService,
  startTextRecognitionWarmUp,
} from "./screenshots/text-recognition-service";
import { resolveShortcutCapture, type CaptureShortcut } from "./screenshots/shortcut-capture";
import { routeCaptureRequest } from "./screenshots/capture-request";
import {
  createCaptureToastWindow,
  saveFromToast,
  type CaptureToastWindow,
} from "./screenshots/capture-toast-window";
import {
  createRecordingReadyWindow,
  type RecordingReadyWindow,
} from "./recording/recording-ready-window";
import { createCaptureWindowHooks } from "./screenshots/capture-window-hooks";
import {
  clearLastQuietCapture,
  peekLastQuietCapture,
  releaseLastQuietCapture,
  takeLastQuietCapture,
  type QuietCapture,
} from "./screenshots/last-quiet-capture";
import { saveCaptureToWorkspace } from "./screenshots/screenshot-save";
import { screenshotTitle } from "@shared/screenshot-title";
import {
  boundsAroundCenter,
  fitPresetToDisplay,
  isEditorPreset,
  WINDOW_PRESETS,
  type WindowPresetName,
} from "@shared/window-size";
import {
  handleMainWindowClose,
  isQuitShortcut,
  secondInstanceAction,
  shouldFlushBeforeClose,
  shouldFlushBeforeQuit,
  shouldQuitOnAllWindowsClosed,
  shouldShowTrayHint,
} from "./window-close-policy";
import { CloseFlush } from "./window-close-flush";

let mainWindow: BrowserWindow | null = null;
let capturePanel: CapturePanelWindow | null = null;
let tray: Tray | null = null;
/** Assigned once `registerRecordingHub` runs inside `app.whenReady`; read
 *  through this closure by handlers defined above that point in the file. */
let hub: RecordingHubHandle | null = null;
/** True while the main window is closing itself after the user confirmed
 *  "Stop and close" on the mid-recording close guard — lets the `close`
 *  listener below allow that specific close through without re-prompting. */
let closingWithRecording = false;
/** True once the user confirmed "Stop and quit" on the mid-recording quit
 *  guard — lets the second `before-quit` (after the recording finalizes) pass
 *  straight through instead of prompting again. */
let quittingWithRecording = false;
/** Mirrors the renderer's `exportActive` message: true while a video export is writing. */
let exportActive = false;
let sweepApplyGate: SweepApplyGate | null = null;
/**
 * The running export's vault lease (maintenance mode, NIW2-561), taken by the
 * acknowledged `export:begin` before the source is read; released on completion,
 * cancellation or the renderer going away.
 */
let exportLease: ActivityLease | null = null;
function endExport(): void {
  exportActive = false;
  exportLease?.release();
  exportLease = null;
  notifyWorkspaceBusyChanged();
}
/** True once the user confirmed "Cancel export and close" — lets the second `close` pass. */
let closingWithExport = false;
/** Same, for "Cancel export and quit" on `before-quit`. */
let quittingWithExport = false;
/** True once `before-quit` passed every guard: the app is really quitting, so the
 *  main window's `close` must close it rather than hide it to the tray (Windows). */
let isQuitting = false;
/** The renderer wrote its pending saves for the close (or quit) in flight, so the re-close
 *  that follows goes through instead of asking again. Cleared once that close ended. */
let closeFlushed = false;
/** Holds a close or a quit for the renderer's save, once at a time, then goes on (features/image-editor-canvas). */
function flushThenContinue(window: BrowserWindow, options: { quit: boolean }): void {
  closeFlush.begin(window, options, (outcome) => {
    if (outcome === "quit") {
      closeFlushed = true;
      app.quit();
      return;
    }
    // A window that went away meanwhile already reset the flag in `closed`: leave it be.
    if (window.isDestroyed()) return;
    closeFlushed = true;
    window.close();
  });
}
/** Holds a window close or a quit until the open editors saved what they still hold. */
const closeFlush = new CloseFlush(IPC_CHANNELS.windowCloseFlush);
ipcMain.on(IPC_CHANNELS.windowCloseFlushResult, (_event, result: { requestId?: unknown }) => {
  if (typeof result?.requestId === "number") closeFlush.answer(result.requestId);
});
/** Set true when the renderer sends `appReady` (its IPC listeners are up), reset
 *  to false whenever a new main window is created. */
let rendererReady = false;
/** Window-triggered actions (start/capture/source-picker) that arrived before the
 *  renderer was ready, flushed on `appReady` so they aren't dropped. */
let pendingRendererSends: Array<{ channel: string; payload?: unknown }> = [];

/**
 * Send a main → renderer channel, or queue it until the renderer signals ready.
 * Fixes the race where a freshly-created window's `did-finish-load` fires before
 * the app shell's React effects register the matching IPC listeners, so the
 * message was silently dropped (the shortcut "did nothing" the first time).
 */
function sendToRenderer(channel: string, payload?: unknown): void {
  const contents = mainWindow?.webContents;
  if (!contents) return;
  if (rendererReady) contents.send(channel, payload);
  else pendingRendererSends.push({ channel, payload });
}

// Chromium picks its display backend before this file runs, so `appendSwitch` is too late:
// a packaged app on Wayland relaunches itself once with the flag, before any window opens
// and before the single-instance lock below, so the copy that exits never holds the lock.
// Dev runs keep native Wayland; pass `-- --ozone-platform=x11` to `bun run dev` instead.
if (
  app.isPackaged &&
  shouldForceXWayland({
    platform: process.platform,
    env: process.env,
    // `process.argv`, not `app.commandLine`: Electron adds its own auto-detected
    // `--ozone-platform=wayland` there, which would read as the user's choice.
    hasOzoneSwitch: process.argv.some((arg) => arg.startsWith("--ozone-platform")),
  })
) {
  const args = [...process.argv.slice(1), "--ozone-platform=x11"];
  if (process.env.APPIMAGE) {
    // An AppImage unmounts its files on exit and its runtime takes `app.relaunch`'s child
    // down with it: start the .AppImage again in a session of its own.
    spawn(process.env.APPIMAGE, args, { detached: true, stdio: "ignore" }).unref();
  } else {
    app.relaunch({ args });
  }
  app.exit(0);
}

// A dev run is a different app from the installed one: its own name and userData directory,
// so it gets its own lock, session, settings and device id (see app-identity.ts). Must run
// before the lock below and before anything reads userData.
const devIdentity = devAppIdentity({
  isPackaged: app.isPackaged,
  hasUserDataDirSwitch: app.commandLine.hasSwitch("user-data-dir"),
  appDataDir: app.getPath("appData"),
});
if (devIdentity) {
  app.setName(devIdentity.name);
  if (devIdentity.userDataDir) app.setPath("userData", devIdentity.userDataDir);
}

// One running copy per user. Mandatory on Windows: closing the window hides the app
// to the tray instead of quitting, so double-clicking the desktop shortcut afterwards
// would otherwise start a second process — a second tray icon, global shortcuts that
// fail to register because the first copy holds them, and two writers on the same
// settings file. The second copy quits before creating any window; the first one is
// told through `second-instance` and brings its window back. The lock is keyed on the
// userData directory, so E2E launches with their own `--user-data-dir` do not collide.
const cursorDiagnosticRun = process.argv.includes(CURSOR_CAPTURE_DIAGNOSTIC_FLAG);
// `KAIPU_FLAG_OVERRIDES` (JSON, e.g. `{"native-cursor-capture":true}`) pins feature flags for
// the UI state catalog and local checks. Unpackaged builds only: a packaged app ignores it
// entirely. Unknown flags and non-boolean values are logged and dropped. Every window gets
// the result as `--kaipu-flag-overrides=` (see `withFlagOverrides`); the preload exposes it as
// `window.electronAPI.flagOverrides`, which the renderer's `isFlagEnabled` reads first.
{
  const { overrides, rejected } = parseFlagOverrides(process.env.KAIPU_FLAG_OVERRIDES, {
    isPackaged: app.isPackaged,
  });
  if (rejected.length > 0) console.warn(`[flags] overrides rejected: ${rejected.join(", ")}`);
  if (Object.keys(overrides).length > 0) {
    console.log(`[flags] overrides active: ${JSON.stringify(overrides)}`);
    setActiveFlagOverrides(overrides);
  }
}

const hasSingleInstanceLock = app.requestSingleInstanceLock();
const sweepQuitGate = new SweepApplyQuitGate({
  gate: () => sweepApplyGate,
  proceed: () => {
    if (hasSingleInstanceLock) app.quit();
  },
});

// `kaipu://` links (reserved for later features) reach the app three ways, and all of them go
// through this one router: macOS `open-url`, the argv of a cold start (Windows and Linux), and
// the argv of a second launch (`second-instance`, below). Sign-in does not use them: the browser
// comes back over a listener on this computer (services/loopback-listener.ts). The lock above is
// the only one in the process: @better-auth/electron's `setupMain` is deliberately NOT used
// because it calls `requestSingleInstanceLock` and registers its own `second-instance` handler,
// which would focus the window even while a recording hides it (see `secondInstanceAction`).
const deepLinks = createDeepLinkRouter();

if (!hasSingleInstanceLock) {
  app.quit();
} else if (!cursorDiagnosticRun) {
  // Only a packaged build owns the scheme. A dev run is Electron's own bundle: registering it
  // would, on Windows, replace the installed app as the handler of every kaipu:// link, and
  // macOS does not route custom schemes to unpackaged apps anyway. (Packaged builds also get
  // the scheme from electron-builder `protocols`.)
  if (app.isPackaged) app.setAsDefaultProtocolClient(DEEP_LINK_SCHEME);

  // macOS, including a cold start by link, which fires this before `ready`.
  app.on("open-url", (event, url) => {
    event.preventDefault();
    deepLinks.receive(url);
  });
  // Windows/Linux cold start: the link is in our own argv.
  deepLinks.receiveArgv(process.argv);

  app.on("second-instance", (_event, argv) => {
    deepLinks.receiveArgv(argv);
    // "Ready" also means the launch Admin mode is set (it needs the settings and the stored
    // session, which `whenReady` registers after `initWorkspaces`): a window created before that
    // would miss `--kaipu-admin-mode=1` and stay the main window for the whole session.
    const action = secondInstanceAction({
      ready: app.isReady() && isLaunchAdminModeSet(),
      recording: !!hub?.isActive(),
    });
    if (action === "show") showMainWindow();
    else if (action === "notify") showAlreadyRecordingNotice();
  });
}

// Must run before `app.whenReady` — privileged scheme registration.
registerMediaScheme();
// `will-quit` disarms the quit deadline; a window created after the quit began is destroyed.
installAppShutdown();

/** Normal window minimums; floored so the main UI / onboarding never break. */
const BASE_MIN_WIDTH = 720;
/** How long after the main window shows the capture overlay's windows start loading hidden. */
const OVERLAY_PREWARM_AFTER_LAUNCH_MS = 3000;
const BASE_MIN_HEIGHT = 560;
/** The screenshot editor (toolbar + canvas + beautify panel) needs more room. */
/**
 * The first-run takeover. Its content does not reflow — four steps, the tallest being
 * Welcome (five feature cards) and Permissions (four rows) — so under this floor the step
 * stops being a page and turns into a scroll well with the footer buttons pushed out of
 * reach. Width is the base floor; only the height needs raising.
 */
const ONBOARDING_MIN_WIDTH = BASE_MIN_WIDTH;
// 700 used to exclude the native title bar; the 48 px bar is now inside the window, which
// takes back 20 px of the step's room (NIW2-621).
const ONBOARDING_MIN_HEIGHT = 720;

/** Ask the renderer to cancel its export, then run `done` once it reports the export stopped
 *  (`exportActive: false`) or after 2 s, whichever comes first. */
function cancelExportThen(done: () => void): void {
  let finished = false;
  const finish = (): void => {
    if (finished) return;
    finished = true;
    // Whatever won, the confirmed cancel is final: don't let the guards prompt a second time.
    endExport();
    clearTimeout(timeout);
    ipcMain.removeListener(IPC_CHANNELS.exportActive, onActive);
    done();
  };
  const onActive = (_event: unknown, active: unknown): void => {
    if (active !== true) finish();
  };
  const timeout = setTimeout(finish, 2000);
  ipcMain.on(IPC_CHANNELS.exportActive, onActive);
  mainWindow?.webContents.send(IPC_CHANNELS.exportCommand, "cancel");
}

/**
 * Create the main window. `showOnReady` defaults to true; pass false when
 * recreating it solely to run the capture flow (the renderer reveals it after a
 * successful shot), so the app doesn't flash to the front and into the capture.
 */
function createWindow(showOnReady = true): void {
  // A fresh window's renderer hasn't registered its IPC listeners yet; block
  // sends until it signals `appReady`.
  rendererReady = false;
  endExport();
  // Create the browser window.
  mainWindow = new BrowserWindow({
    title: "Kaipu Record",
    width: 900,
    height: 670,
    minWidth: BASE_MIN_WIDTH,
    minHeight: BASE_MIN_HEIGHT,
    show: false,
    autoHideMenuBar: true,
    // Our own title bar: logo, name and workspace switcher in the chrome (NIW2-621).
    ...mainWindowChrome(process.platform, getAppSettings().theme),
    ...(process.platform === "linux" ? { icon } : {}),
    // Windows draws the taskbar button from the window icon while the app runs; the full-bleed
    // .ico is the one the installer and the shortcuts use (the PNG carries the macOS margin).
    ...(process.platform === "win32" ? { icon: windowsIcon } : {}),
    webPreferences: withFlagOverrides({
      preload: join(__dirname, "../preload/index.js"),
      sandbox: false,
    }),
  });

  mainWindow.webContents.setBackgroundThrottling(false);
  // "Work — Kaipu Record" once a second workspace exists; follows every switch.
  attachWindowTitle(mainWindow);
  // The recorder lives in this renderer: a stall shows in the terminal, take or not.
  mainWindow.on("unresponsive", () => console.warn("[record-timing] main window unresponsive"));
  mainWindow.on("responsive", () => console.warn("[record-timing] main window responsive again"));

  mainWindow.on("ready-to-show", () => {
    if (showOnReady) mainWindow?.show();
  });

  mainWindow.on("closed", () => {
    mainWindow = null;
    closingWithRecording = false;
    closingWithExport = false;
    closeFlushed = false;
    endExport();
    // A window closed mid-countdown takes its renderer, and the take with it. Release the
    // pending take (tray, Esc, shade) here; the user closed the window, so do not reopen it.
    hub?.forceReset();
  });

  // Closing the window mid-recording (the red button, or Cmd+W where the app
  // stays alive in the tray) would otherwise orphan the recording: the bar
  // sticks around with a frozen timer, the Dock policy is never restored, and
  // the Capture Panel stays locked until app restart. Confirm, then run the
  // recorder's normal stop path (finalizing what's on disk so far) before
  // actually closing — with a timeout so the window is never stuck if the
  // renderer is unresponsive.
  //
  // Each guard returns whether it took this close over (prevented it), so the
  // close-to-tray step below never hides over a guard's confirmation.
  const recordingCloseGuard = (event: Electron.Event): boolean => {
    if (closingWithRecording || !hub?.isActive()) return false;
    event.preventDefault();
    const t = createMainTranslator(getAppSettings().locale);
    const choice = dialog.showMessageBoxSync(mainWindow!, {
      type: "warning",
      buttons: [t("dialogs.cancel"), t("dialogs.stopAndClose")],
      defaultId: 0,
      cancelId: 0,
      message: t("dialogs.recordingInProgress"),
      detail: t("dialogs.closeStopsDetail"),
    });
    if (choice !== 1) {
      // Cancelling here aborts a quit already past `before-quit`, if one was in
      // flight: the app keeps running, so the next close must hide again, and a pending
      // "Restart now" is dropped with the quit.
      isQuitting = false;
      cancelRelaunchRequest();
      return true;
    }
    closingWithRecording = true;
    mainWindow?.webContents.send(IPC_CHANNELS.recordingCommand, "stop");
    proceedWhenRecordingStops({
      ipc: ipcMain,
      channel: IPC_CHANNELS.recordingStop,
      timeoutMs: 5000,
      // The renderer hung: no `recordingStop` will come, so the hub would stay "recording".
      onTimeout: () => hub?.forceReset(),
      proceed: () => mainWindow?.close(),
    });
    return true;
  };

  // The export runs in this window's renderer, so closing the window destroys it mid-write and
  // leaves a `.part` file behind. Confirm, then ask the renderer to cancel (it deletes the
  // `.part`) and close once it reports the export stopped — with a timeout so the window is
  // never stuck. The recording guard above has priority and returns first.
  const exportCloseGuard = (event: Electron.Event): boolean => {
    if (closingWithExport || !exportActive || hub?.isActive()) return false;
    event.preventDefault();
    const t = createMainTranslator(getAppSettings().locale);
    const choice = dialog.showMessageBoxSync(mainWindow!, {
      type: "warning",
      buttons: [t("dialogs.cancel"), t("dialogs.cancelExportAndClose")],
      defaultId: 0,
      cancelId: 0,
      message: t("dialogs.exportInProgress"),
      detail: t("dialogs.closeCancelsExportDetail"),
    });
    if (choice !== 1) {
      // Cancelling here aborts a quit already past `before-quit`, if one was in
      // flight: the app keeps running, so the next close must hide again, and a pending
      // "Restart now" is dropped with the quit.
      isQuitting = false;
      cancelRelaunchRequest();
      return true;
    }
    closingWithExport = true;
    cancelExportThen(() => mainWindow?.close());
    return true;
  };

  // Windows keeps the app in the tray: a close the guards let through hides the
  // window instead, unless the app is quitting. A confirmed "Stop and close" /
  // "Cancel export and close" re-closes with its flag set, passes the guards, and
  // lands here — so on Windows it hides too. macOS and Linux close as before.
  mainWindow.on("close", (event) => {
    const guardTookOver = recordingCloseGuard(event) || exportCloseGuard(event);
    // A guard that took over ends this close: its own re-close flushes again if it goes on.
    if (guardTookOver) closeFlushed = false;
    // The editor's last edits must reach the vault before the page goes (features/image-editor-canvas).
    const window = mainWindow;
    if (
      window &&
      shouldFlushBeforeClose({
        platform: process.platform,
        isQuitting,
        guardTookOver,
        flushed: closeFlushed,
        rendererReady,
      })
    ) {
      event.preventDefault();
      flushThenContinue(window, { quit: false });
      return;
    }
    handleMainWindowClose(
      event,
      { platform: process.platform, isQuitting, guardTookOver },
      hideMainWindowToTray,
    );
  });

  // Windows: Ctrl+Q quits, as the tray menu's Quit does (the hidden menu bar binds nothing).
  mainWindow.webContents.on("before-input-event", (event, input) => {
    if (!isQuitShortcut(input, process.platform)) return;
    event.preventDefault();
    app.quit();
  });

  // Windows log-off / shutdown ends the app without `before-quit`; let the close through.
  mainWindow.on("session-end", () => {
    isQuitting = true;
  });

  // If the renderer crashes/OOMs mid-recording there is no `recordingStop` IPC
  // coming — without this the hub's activity would stay "active" forever (bar
  // stuck, Dock policy never restored, Capture Panel permanently locked).
  mainWindow.webContents.on("render-process-gone", (_event, details) => {
    console.error("main renderer process gone", details.reason);
    hub?.forceReset({ revealAbandoned: true });
    // The renderer that owned the export is gone; nothing is left to cancel.
    endExport();
  });
  // A plain reload drops the page mid-export without an `exportActive: false`: free the
  // vault as the old page goes, not only once the new one mounts (`appReady`). The export's
  // output take is the recording hub's to abort.
  onPageGone(mainWindow.webContents, endExport);

  mainWindow.webContents.setWindowOpenHandler((details) => {
    shell.openExternal(details.url);
    return { action: "deny" };
  });

  // HMR for renderer base on electron-vite cli.
  // Load the remote URL for development or the local html file for production.
  if (is.dev && process.env["ELECTRON_RENDERER_URL"]) {
    mainWindow.loadURL(process.env["ELECTRON_RENDERER_URL"]);
  } else {
    mainWindow.loadFile(join(__dirname, "../renderer/index.html"));
  }
}

/**
 * Hide the main window in place of closing it (Windows close-to-tray). Clears the
 * guards' one-shot "closing" flags the way `closed` would, so the next close while
 * recording or exporting asks again. The first time, tell the user the app is still
 * running with a native notification — shown now, as the window disappears, because
 * that is the moment they might think the app quit. The flag is persisted only once
 * the notification was actually shown.
 */
function hideMainWindowToTray(): void {
  closingWithRecording = false;
  closingWithExport = false;
  mainWindow?.hide();
  const settings = getAppSettings();
  if (
    !shouldShowTrayHint({
      platform: process.platform,
      trayHintShown: settings.trayHintShown,
      notificationSupported: Notification.isSupported(),
    })
  ) {
    return;
  }
  const t = createMainTranslator(settings.locale);
  new Notification({
    title: t("tray.closedToTrayTitle"),
    body: t("tray.closedToTrayBody"),
  }).show();
  updateAppSettings({ trayHintShown: true });
}

/** Show & focus the main window, recreating it if it was closed. */
function showMainWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

/**
 * Open the main window and tell its Record page to start (recording runs in the
 * main renderer, not the transparent panels). Shared by the Capture Panel's
 * Start button and the global "Start recording" shortcut. The Record page's
 * `startRecording` guards on a selected source / not-already-recording.
 */
function showAlreadyRecordingNotice(): void {
  if (!Notification.isSupported()) return;
  const t = createMainTranslator(getAppSettings().locale);
  new Notification({
    title: t("dialogs.alreadyRecordingTitle"),
    body: t("dialogs.alreadyRecordingBody"),
  }).show();
}

function triggerStartRecording(options: { reveal?: boolean; countdownDone?: boolean } = {}): void {
  if (hub?.isActive()) {
    // Don't un-hide the (deliberately hidden) main window into an active
    // recording — it would get burned into the video with no explanation.
    // Let the user know the shortcut landed instead of silently no-oping.
    capturePanel?.hide();
    showAlreadyRecordingNotice();
    return;
  }
  // A direct start (Capture Panel, no overlay) begins its timeline here; an overlay start
  // began it at the selector.
  if (options.reveal === false) markRecordTiming("start request sent to the recorder");
  else beginRecordTiming("start requested (no overlay)");
  capturePanel?.hide();
  if (options.reveal === false) {
    // The countdown runs on the region the overlay chose (the recording shade); the
    // recorder lives in the main window, which must exist but stays out of sight.
    if (!mainWindow || mainWindow.isDestroyed()) createWindow(false);
  } else {
    showMainWindow();
  }
  // The overlay already counted down: the recorder starts the take at once.
  if (options.countdownDone) {
    sendToRenderer(IPC_CHANNELS.recordingRequestStart, { countdownDone: true });
  } else {
    sendToRenderer(IPC_CHANNELS.recordingRequestStart);
  }
}

/**
 * "Start recording" (Record page, tray, the `startRecording` shortcut) and the mode chips:
 * open the selector, the capture overlay with the `record` intent, in `requested` or in the
 * last used mode (design "Kaipu Record Modes"). A chip also makes its mode the last used one.
 * Window has no overlay picker while NIW2-469 keeps it off, so it opens the thumbnail picker
 * on the Record page, which starts the countdown once a window is picked.
 */
function triggerRecordSelector(requested?: CaptureMode): void {
  // A pending take (countdown) is refused like an active one: a second overlay would land in
  // the video, and the hub's held Esc would cancel the countdown instead of the overlay.
  if (hub?.isActive() || hub?.isPending()) {
    capturePanel?.hide();
    showAlreadyRecordingNotice();
    return;
  }
  beginRecordTiming(`start clicked (${requested ?? "last"} mode)`);
  const settings = getAppSettings();
  if (requested && requested !== settings.recordingMode) {
    updateAppSettings({ recordingMode: requested });
  }
  const mode = requested ?? settings.recordingMode;
  capturePanel?.hide();
  if (!isEnabledCaptureMode(mode)) {
    showMainWindow();
    sendToRenderer(IPC_CHANNELS.recordingRequestSourcePicker, { startOnPick: true });
    return;
  }
  // The Record answer needs the display's screen source: list them while the overlay opens.
  hub?.prefetchScreenSources();
  triggerCaptureScreenshot({ mode, intent: "record" });
}

/**
 * Open the main window and tell its Record page to open the source picker — the
 * Capture Panel's "Change" button (the panel can't pick a screen; the picker + source
 * enumeration live in the main renderer). Mirrors `triggerStartRecording`.
 */
function triggerChooseSource(): void {
  capturePanel?.hide();
  showMainWindow();
  sendToRenderer(IPC_CHANNELS.recordingRequestSourcePicker);
}

/**
 * Show the main window on a route. The renderer uses a hash router, so changing the
 * hash navigates in place without a reload. A window that had to be recreated is
 * still loading, so the hash is set once it has finished.
 */
function showMainWindowAt(route: string): void {
  const recreated = !mainWindow || mainWindow.isDestroyed();
  showMainWindow();
  const win = mainWindow;
  if (!win || win.isDestroyed()) return;
  const go = (): void => {
    void win.webContents.executeJavaScript(`window.location.hash = ${JSON.stringify("#" + route)}`);
  };
  if (recreated || win.webContents.isLoading()) win.webContents.once("did-finish-load", go);
  else go();
}

/** Bring the app back to the foreground from any state (the rescue shortcut). */
function bringAppToFront(): void {
  showMainWindow();
  applyDockPolicy();
  app.focus({ steal: true });
}

/**
 * A capture may run over the take in progress: the flag is on and the recorder is recording
 * or paused. The countdown, "Starting…" and "Saving…" are refused, so `⌘⇧1` there notifies
 * and never reaches the renderer.
 */
const allowDuringTake = (): boolean =>
  captureWhileRecordingEnabled() && hub?.canCaptureNow() === true;

/**
 * Triggered by the global `⌘⇧1` hotkey. Just broadcasts `screenshot:hotkey` so the
 * AppShell runs `useScreenshotCapture().capture()`. It deliberately does NOT bring
 * the window forward: the native `screencapture` region selector floats above
 * everything, and `screenshotCapture` then hides the app so it isn't in the shot
 * (see `captureWindowHooks`). The window comes back via `revealAfterCapture`. A recording in
 * progress is refused here with a system notification (see `routeCaptureRequest`).
 */
function triggerCaptureScreenshot(request: CaptureRequestPayload): void {
  routeCaptureRequest({
    isRecordingActive: () => (hub?.isActive() || hub?.isPending()) ?? false,
    allowDuringTake,
    notifyBusy: () => {
      // The main window is hidden during a take, so the renderer cannot show its
      // "finish the recording first" toast — use a system notification.
      if (!Notification.isSupported()) return;
      const t = createMainTranslator(getAppSettings().locale);
      new Notification({
        title: t("dialogs.captureWhileRecordingTitle"),
        body: t("screenshots.captureWhileRecording"),
      }).show();
    },
    forwardToRenderer: () => {
      // The capture flow runs in the renderer, so the window must exist. If it was
      // closed (macOS keeps the app alive in the tray), recreate it HIDDEN — never
      // show a hidden one: the capture handler hides the window anyway, and bringing
      // it forward here would put the app back in the shot. The renderer reveals it
      // after a successful capture.
      if (!mainWindow || mainWindow.isDestroyed()) createWindow(false);
      sendToRenderer(IPC_CHANNELS.screenshotHotkey, request);
    },
  });
}

/**
 * The overlay chose what to record (desktop/recording-pipeline). Record starts the take through the
 * same path as the tray's Start; Use selection only sets the target, and opens the tray panel when
 * the app is out of sight, so the choice is visible next to the Record button. A take already
 * running is never touched.
 */
async function applyRecordTarget(target: RecordTarget): Promise<void> {
  if (!hub) return;
  if (hub.isActive()) {
    showAlreadyRecordingNotice();
    return;
  }
  markRecordTiming(`overlay answered (${target.start ? "record" : "use selection"})`);
  const applied = await hub.selectArea(target.displayId, target.rect, target.ratio);
  if (!applied) {
    // The overlay kept the main window hidden for a countdown that will not come: bring the
    // app back, so a pick that failed (display gone, area too small) is never silent.
    if (target.start) showMainWindow();
    return;
  }
  // What the user recorded with is what "Start recording" opens next time.
  const mode: CaptureMode = target.rect ? "frame" : "screen";
  if (getAppSettings().recordingMode !== mode) updateAppSettings({ recordingMode: mode });
  if (target.start) {
    // If the recorder never starts (a dialog in the hidden window, no source, not idle) or
    // the countdown is cancelled, the hidden app comes back instead of staying out of sight.
    hub.prepareRegionCountdown(
      target.displayId,
      target.rect,
      showMainWindow,
      target.countdownDone ? { countdownDone: true } : undefined,
    );
    // The renderer is not told the target: `selectArea` broadcast it as settings, and the
    // recorder reads source and area when its countdown ends, not when the request lands; an
    // acquisition it made during the countdown with an older target is released (recorder-store
    // test "resolves the take's input again when the countdown ends"). A start path without a
    // countdown must carry the target in the request instead.
    triggerStartRecording(
      target.countdownDone ? { reveal: false, countdownDone: true } : { reveal: false },
    );
    return;
  }
  const mainVisible = !!mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible();
  if (!mainVisible && tray && capturePanel) capturePanel.show(tray.getBounds());
}

/** Set once the screenshot IPC is registered; until then a shortcut trusts the stored mode. */
let screenshotHandlers: ScreenshotHandlers | null = null;
/** The local transcription service; quitting signals its running job so the engine child ends. */
let transcription: TranscriptionService | null = null;

/**
 * A capture shortcut: the generic one opens the overlay in the current mode, the Window
 * one in Window mode. The mode becomes current only when a capture in it
 * succeeds (the capture handler remembers it). See `resolveShortcutCapture`.
 */
function triggerShortcutCapture(action: CaptureShortcut): void {
  const { mode } = resolveShortcutCapture(
    action,
    getAppSettings().screenshotMode,
    screenshotHandlers?.supportedModes() ?? null,
  );
  triggerCaptureScreenshot({ mode });
}

/**
 * A widget key (⌘⇧1 `captureScreenshot`, ⌘⇧2 `startRecording`): open the capture widget in the
 * key's intent, close it on a second press of the same key, or switch its intent when the
 * other key is pressed. The decision is `decideWidgetShortcut`.
 */
function pressWidgetKey(key: WidgetShortcutKey): void {
  const intent = key === "record" ? "record" : "capture";
  const decision = decideWidgetShortcut({
    key,
    takeActive: hub?.isActive() ?? false,
    takePending: hub?.isPending() ?? false,
    overlayOpen: isCaptureOverlayOpen(),
    overlayIntent: captureOverlayIntent(),
  });
  switch (decision) {
    case "stop":
      markRecordTiming("record shortcut pressed again: stop sent to the recorder");
      mainWindow?.webContents.send(IPC_CHANNELS.recordingCommand, "stop");
      return;
    case "close":
      cancelCaptureOverlay();
      return;
    case "switch":
      switchCaptureOverlayIntent(intent);
      return;
    case "during-take":
      // What ⌘⇧1 always did over a take: capture quietly, or the "finish the recording" notice.
      triggerShortcutCapture("captureScreenshot");
      return;
    case "open":
      if (key === "record") triggerRecordSelector();
      else triggerShortcutCapture("captureScreenshot");
      return;
  }
}

/** The toast after a quiet capture; created once the app is ready. */
let captureToast: CaptureToastWindow | null = null;
/** "Your video is ready", floating on the desktop after a take; created once the app is ready. */
let recordingReady: RecordingReadyWindow | null = null;

/** Window orchestration handed to the screenshot IPC (hide for the shot, reveal after). */
const captureWindowHooks = createCaptureWindowHooks({
  platform: process.platform,
  mainWindow: () => mainWindow,
  hideCapturePanel: () => capturePanel?.hide(),
  dismissToast: () => captureToast?.dismiss(),
  hideCameraBubble: () => hub?.hideCameraBubbleForCapture(),
  restoreCameraBubble: () => hub?.restoreCameraBubbleAfterCapture(),
  suspendTakeEscape: () => hub?.suspendEscapeForCapture(),
  resumeTakeEscape: () => hub?.resumeEscapeAfterCapture(),
  showMainWindow,
  bringAppToFront,
});

/**
 * The capture toast asked the main window for a saved screenshot (Annotate, Open in
 * Library). Routes are keyed by asset id, the toast knows the vault id: resolve it, then
 * let the renderer navigate and reveal the window itself (`revealAfterCapture`), so it
 * comes back already on the item — the same hand-off as the capture hotkey.
 */
function openSavedScreenshot(target: "editor" | "library", id: string): void {
  if (hub?.isActive() || hub?.isPending()) return;
  void vaultActivity
    .run("library", () => currentVault().describe(id))
    .then((item) => {
      if (!item) {
        console.warn(`[screenshot] toast: ${id} is no longer in the vault`);
        return;
      }
      // The lookup is async: a take may have started while it ran.
      if (hub?.isActive() || hub?.isPending()) return;
      if (!mainWindow || mainWindow.isDestroyed()) createWindow(false);
      sendToRenderer(IPC_CHANNELS.screenshotOpenSaved, { target, assetId: item.assetId });
    })
    .catch((error: unknown) => console.error("[screenshot] toast: open saved failed", error));
}

/** The preview card's Saved: show the item's file in Finder / Explorer. */
async function revealSavedScreenshot(id: string): Promise<void> {
  const path = await vaultActivity.run("library", () => currentVault().filePath(id));
  // The lookup is async: a take may have started while it ran, and Finder would open on it.
  if (hub?.isActive() || hub?.isPending()) return;
  shell.showItemInFolder(path);
}

/** The preview card's Copy on a saved shot: its file as it is now. */
function readSavedScreenshot(id: string): Promise<Buffer> {
  return vaultActivity.run("library", async () => {
    const vault = currentVault();
    // An offloaded shot (synced folder) is never read: that would download it
    // (features/synced-workspaces).
    return vault.readLocalFile(await vault.filePath(id));
  });
}

/** PNG bytes onto the clipboard; throws on bytes that are not an image. */
function copyPngToClipboard(png: Buffer): void {
  const image = nativeImage.createFromBuffer(png);
  if (image.isEmpty()) throw new Error("screenshot bytes are not a readable image");
  clipboard.writeImage(image);
}

/** Annotate on a copy-only toast: hand the kept bytes to the editor (it reveals the window). */
function openQuietCapture(capture: QuietCapture): void {
  if (hub?.isActive() || hub?.isPending()) return;
  if (!mainWindow || mainWindow.isDestroyed()) createWindow(false);
  const { png, width, height, mode } = capture;
  sendToRenderer(IPC_CHANNELS.screenshotOpenQuietCapture, {
    png: png.buffer.slice(png.byteOffset, png.byteOffset + png.byteLength),
    width,
    height,
    mode,
  });
}

/** Drag copies of every connected workspace (startup and quit); best-effort. */
async function cleanupDragCopiesEverywhere(): Promise<void> {
  for (const path of await availableWorkspacePaths().catch(() => [])) {
    await cleanupDragCopies(path).catch(() => {});
  }
  // A synced workspace keeps its drag copies in userData (decision 15), connected or not.
  await cleanupScratchDragCopies(app.getPath("userData")).catch(() => {});
}

/** Stranded takes of every connected workspace, each into its own folder. */
async function recoverStrandedEverywhere(): Promise<void> {
  const title = createMainTranslator(getAppSettings().locale)("library.recoveredRecordingTitle");
  const active = activeWorkspace().path;
  for (const vaultDir of await availableWorkspacePaths().catch(() => [])) {
    try {
      // A synced workspace stages its takes in its scratch folder; both it and `.kaipu/tmp/`
      // are swept, whatever this launch's detection says.
      const scratch = scratchStagingFor(vaultDir);
      const r = await recoverStrandedRecordings({
        vaultDir,
        ...(vaultDir === active ? { fallbackTempDir: app.getPath("temp") } : {}),
        ...(scratch ? { extraStagingDirs: [scratch] } : {}),
        placeByRename: syncedStagingFor(vaultDir) !== null,
        title,
      });
      if (r.recovered.length) console.info(`recovered ${r.recovered.length} stranded recording(s)`);
      if (r.failed.length) console.warn("stranded recordings left in place", r.failed);
    } catch (error) {
      console.error("stranded recording sweep failed", error);
    }
  }
}

// This method will be called when Electron has finished
// initialization and is ready to create browser windows.
// Some APIs can only be used after this event occurs.
app.whenReady().then(async () => {
  // A second copy is already quitting (see the single-instance lock above).
  if (!hasSingleInstanceLock) return;

  if (cursorDiagnosticRun) {
    await openCursorCaptureDiagnostic();
    return;
  }

  // One server per run (features/server-profiles): the session, the upload queue, the caches and
  // the flags below all come from this one profile, so they cannot disagree.
  const servers = openServerProfiles(app.getPath("userData"));
  const server = servers.active;
  setLaunchServer(server);
  // Before anything can report an error: analytics never carries another server's address.
  setAnalyticsServerKind(server.kind);
  hideFromAnalytics(
    servers
      .list()
      .filter((entry) => entry.kind === "custom")
      .flatMap(serverIdentityStrings),
  );
  // The ops panel's switches (features/ops-panel): the saved answer; the API is asked behind it.
  const opsFlags = loadOpsFlags({
    serverUrl: server.origin,
    file: join(server.directory, "ops-flags.json"),
    account: readStoredAccount(server.directory),
  });

  // The workspace registry first (features/workspaces): the first launch after the upgrade migrates
  // the library into "Default workspace", and every window's preload reads the stamp.
  await initWorkspaces();
  // Before any window exists: each one gets the decisions as a launch argument.
  setLaunchOpsFlags(await opsFlags);

  // Set app user model id for windows
  electronApp.setAppUserModelId("com.niway.kaipu-record");

  // Set the Dock and ⌘-Tab icon from the brand icon (derived by scripts/generate-app-icons.sh).
  // A dev run is Electron's own bundle and would show Electron's icon. A packaged run sets it
  // too: macOS can keep drawing a cached icon from an older install after the bundle's .icns
  // changed (the play-mark triangle survived 0.16 and 0.17 on one machine until the system
  // icon cache was cleared), and an explicit icon wins over that cache while the app runs.
  // It does not change the icon of the closed app or Finder: those still follow the bundle.
  if (process.platform === "darwin") app.dock?.setIcon(icon);

  // Default open or close DevTools by F12 in development
  // and ignore CommandOrControl + R in production.
  // see https://github.com/alex8088/electron-toolkit/tree/master/packages/utils
  app.on("browser-window-created", (_, window) => {
    optimizer.watchWindowShortcuts(window);
  });

  // Drag copies left by a previous run (crash, force quit) are stale; best-effort, in every
  // workspace that is connected.
  void cleanupDragCopiesEverywhere();
  cleanupLegacyDragCopies(app.getPath("temp")).catch(() => {});

  // The renderer reports when a video export starts and stops (NIW2-218); the close and quit
  // guards read it. Registered once, not per window.
  ipcMain.on(IPC_CHANNELS.exportActive, (_event, active: unknown) => {
    if (active === true) {
      exportActive = true;
      notifyWorkspaceBusyChanged();
    } else endExport();
  });
  // Before an export reads its source: refused while "Check and fix files" runs.
  ipcMain.handle(IPC_CHANNELS.exportBegin, () => {
    const lease = vaultActivity.admit("export");
    exportLease?.release();
    exportLease = lease;
  });

  // IPC test
  ipcMain.on("ping", () => console.log("pong"));

  // The app shell finished mounting and registered its IPC listeners — flush any
  // window-triggered actions that arrived while it was still loading.
  ipcMain.on(IPC_CHANNELS.appReady, (event) => {
    if (event.sender !== mainWindow?.webContents) return;
    rendererReady = true;
    // A reloaded renderer has no export running, whatever it last reported.
    if (exportLease) endExport();
    const queued = pendingRendererSends;
    pendingRendererSends = [];
    for (const { channel, payload } of queued) mainWindow?.webContents.send(channel, payload);
  });

  // Persisted app settings (+ apply the Dock/switcher policy and launch-at-login).
  registerSettings();
  // The website origin that hosts the browser sign-in page. Not fatal when missing: the app
  // still runs, email sign-in works, and starting a browser sign-in reports "not configured"
  // instead of failing silently.
  const webOrigin = server.webUrl ?? undefined;
  let browserSignIn: ReturnType<typeof createBrowserSignInClient> | undefined;
  try {
    if (!webOrigin) throw new Error("this server has no known web address");
    browserSignIn = createBrowserSignInClient(
      { serverUrl: server.origin, webUrl: webOrigin },
      {
        // The page the browser gets back, in the app's language at that moment.
        pages: () => {
          const { locale } = getAppSettings();
          const t = createMainTranslator(locale);
          return {
            done: {
              lang: locale,
              title: t("auth.returnDoneTitle"),
              body: t("auth.returnDoneBody"),
            },
            failed: {
              lang: locale,
              title: t("auth.returnFailedTitle"),
              body: t("auth.returnFailedBody"),
            },
          };
        },
        // Never while a recording hides the window.
        onReturn: () => {
          if (!hub?.isActive()) showMainWindow();
        },
      },
    );
  } catch (error) {
    console.error("browser sign-in is disabled", error);
  }
  const sessionConfig = { serverUrl: server.origin, directory: server.directory };
  const auth = registerAuth(sessionConfig, () => mainWindow, {
    browser: browserSignIn,
    webUrl: webOrigin,
    sendToRenderer,
  });
  appShutdown.register({ name: "sign-in listener", dispose: () => browserSignIn?.close() });
  // Admin mode (features/admin-mode): the mode is decided HERE, once, from the stored session and
  // the preference, before any window is created, and never changes for this process. Every window
  // gets it as a launch argument (`withFlagOverrides`), so a renderer has it synchronously before
  // its first render. A sign-out or a setting change later only makes a restart pending.
  const adminMode = computeAdminMode({
    adminModeSetting: getAppSettings().adminMode,
    session: auth.getAdminSession(),
  });
  setLaunchAdminMode(adminMode);
  if (adminMode) console.log("[admin] Admin mode: every release flag is on for this session");
  const adminModeIpc = registerAdminModeIpc({
    getMainWindow: () => mainWindow,
    session: auth.getAdminSession,
    setting: () => getAppSettings().adminMode,
    setSetting: (value) => {
      updateAppSettings({ adminMode: value });
    },
    // Through the quit guards (a recording or an export asks first), then start again.
    relaunch: () => {
      requestRelaunchOnQuit();
      app.quit();
    },
  });
  auth.onAdminChanged(adminModeIpc.notifyChanged);
  onSettingsKeysChanged(["adminMode"], adminModeIpc.notifyChanged);
  const serverIpc = registerServerIpc({
    profiles: servers,
    getMainWindow: () => mainWindow,
    // Through the quit guards, like Admin mode: a recording or an export asks first.
    relaunch: (onCancel) => {
      requestRelaunchOnQuit(onCancel);
      app.quit();
    },
    signOut: async (other) => {
      const account = readStoredAccount(other.directory);
      if (!account) return;
      const limit = AbortSignal.timeout(5_000);
      await signOutRemote({ serverUrl: other.origin }, account.token, limit);
    },
    hideFromAnalytics,
  });
  // What the server offers now is read behind the launch, and used by the next one.
  void serverIpc.refreshActive().catch(() => {});
  deepLinks.start();
  initMainAnalytics(getDeviceId(), getAppSettings().diagnosticsEnabled);
  onSettingsChanged((settings) => setMainAnalyticsEnabled(settings.diagnosticsEnabled));
  registerAnalyticsIpc();
  registerFlagOverridesIpc();
  const nativeTransport = registerNativeCaptureTransport(
    () => mainWindow?.webContents,
    () => hub?.currentArea(),
  );

  // Capture Panel → show the main window (the panel's "Open ↗" button).
  ipcMain.on("capture-panel:open-main", () => {
    capturePanel?.hide();
    showMainWindow();
  });

  // Capture Panel → "Setup": the main window on the Capture page, where the sources and
  // devices are set up.
  ipcMain.on(IPC_CHANNELS.capturePanelOpenSetup, () => {
    capturePanel?.hide();
    showMainWindowAt(ROUTES.record);
  });

  // Capture Panel "Start" → open the main window and tell its Record page to start.
  ipcMain.on(IPC_CHANNELS.recordingRequestStart, () => triggerStartRecording());

  // Record page / Capture Panel "Start recording" or a mode chip → open the selector.
  ipcMain.on(IPC_CHANNELS.recordingRequestSelector, (_event, request?: { mode?: unknown }) => {
    triggerRecordSelector(isCaptureMode(request?.mode) ? request.mode : undefined);
  });

  // Capture Panel "Change" → open the main window and open its source picker.
  ipcMain.on(IPC_CHANNELS.recordingRequestSourcePicker, triggerChooseSource);

  // The Screenshot entry (Capture page, tray popover) or the control bar → dismiss the panel
  // and run the interactive capture. No mode: the stored one, the same path as ⌘⇧1.
  ipcMain.on(IPC_CHANNELS.screenshotRequestCapture, (_event, request?: { mode?: unknown }) => {
    capturePanel?.hide();
    if (isCaptureMode(request?.mode)) {
      triggerCaptureScreenshot({ mode: request.mode });
    } else {
      triggerShortcutCapture("captureScreenshot");
    }
  });

  // App version for the renderer-side version gate.
  ipcMain.handle(IPC_CHANNELS.getAppVersion, () => app.getVersion());

  // Per-action registration state of the global shortcuts (for the Settings UI).
  ipcMain.handle(IPC_CHANNELS.shortcutsGetStatus, () => getShortcutStatus());
  // While the Settings UI captures a new binding, release the global shortcuts so
  // the combo reaches the renderer (and doesn't fire the action being rebound).
  // `resume` only arrives from the React effect cleanup — if the window is closed
  // (Cmd+W) while still "listening", that cleanup never runs, so ALL global
  // shortcuts (including the ⌘⌃O rescue) would stay dead until a settings change
  // or relaunch. Re-register when the suspending window is destroyed as a backstop.
  let shortcutsSuspendedBy: Electron.WebContents | null = null;
  ipcMain.on(IPC_CHANNELS.shortcutsSuspend, (event) => {
    unregisterGlobalShortcuts();
    if (shortcutsSuspendedBy !== event.sender) {
      shortcutsSuspendedBy = event.sender;
      event.sender.once("destroyed", () => {
        if (shortcutsSuspendedBy === event.sender) {
          applyGlobalShortcuts();
          shortcutsSuspendedBy = null;
        }
      });
    }
  });
  ipcMain.on(IPC_CHANNELS.shortcutsResume, () => {
    applyGlobalShortcuts();
    shortcutsSuspendedBy = null;
  });

  // Recording: screen/window source enumeration.
  registerRecordingSourceHandlers();

  // Recording engine: disk writer, control-bar window, state relay.
  hub = registerRecordingHub(
    () => mainWindow,
    (activity) => {
      setTrayRecording(activity.active);
      // A card already on screen when a take begins goes away (features/screenshot-capture-flow). `hub` is assigned by now.
      captureToast?.recordingChanged((hub?.isActive() || hub?.isPending()) ?? false);
    },
    setTrayCountdown,
    nativeTransport,
  );

  // Global (system-wide) shortcuts. Reuse the existing start/stop paths so the
  // recorder logic stays in one place. Re-register when the bindings change.
  registerGlobalShortcuts({
    getShortcuts: () => getAppSettings().shortcuts,
    handlers: {
      // ⌘⇧2 opens the capture widget in the recording intent, ⌘⇧1 in the screenshot one. A
      // second press of the same key closes it (or, for ⌘⇧2, stops a take: a countdown too,
      // the renderer's "stop" cancels it); the other key switches the open widget's intent.
      startRecording: () => pressWidgetKey("record"),
      bringToFront: bringAppToFront,
      captureScreenshot: () => pressWidgetKey("capture"),
      captureWindow: () => triggerShortcutCapture("captureWindow"),
      captureInstant: () => triggerCaptureScreenshot({ mode: "screen", intent: "instant" }),
    },
    onFired: (action) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(IPC_CHANNELS.shortcutFired, action);
      }
    },
  });
  onSettingsKeysChanged(["shortcuts"], () => applyGlobalShortcuts());
  // Windows / Linux: the native caption buttons follow the theme the renderer paints.
  if (hasTitleBarOverlay(process.platform)) {
    onSettingsKeysChanged(["theme"], (settings) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.setTitleBarOverlay(titleBarOverlay(settings.theme));
      }
    });
  }
  // Rebuild the native tray menu when the language (or a shortcut it labels) changes.
  onSettingsKeysChanged(["locale", "shortcuts"], (settings) => rebuildTrayMenu(settings.locale));

  // Cloud transfers (features/cloud-transfers): the persistent upload queue and its IPC.
  let refreshCloudCatalog: (() => Promise<unknown>) | null = null;
  const catalogCache = new CatalogCache(server.directory);
  const cloudTransfers = registerCloudTransferHandlers({
    auth,
    serverUrl: server.origin,
    directory: server.directory,
    refreshCatalog: async () => {
      await refreshCloudCatalog?.();
    },
    cache: catalogCache,
  });
  // Library: local recordings vault + cloud catalog.
  const libraryHandlers = registerLibraryVaultHandlers({
    auth,
    serverUrl: server.origin,
    isExportActive: () => exportActive,
    isRecordingActive: () => recordingBlocksTrash(hub),
    transferFor: (assetId) => cloudTransfers.service.transferForAsset(assetId),
    transfers: cloudTransfers.service,
    cache: catalogCache,
  });
  refreshCloudCatalog = () => libraryHandlers.refreshCatalog(true);
  sweepApplyGate = {
    hasPending: () => libraryHandlers.hasPendingSweepApply(),
    wait: () => libraryHandlers.waitForSweepApply(),
  };
  // Recover any interrupted Trash move before the first list; the 30-day purge runs in background.
  await initializeVaultTrash().catch((error) => console.error("vault trash startup failed", error));
  registerCloudStorageHandlers({ auth, serverUrl: server.origin });
  registerSaveTextFileIpc();
  transcription = registerTranscriptionIpc({
    engineRoot: join(app.getPath("userData"), "speech-engine"),
    modelsRoot: join(app.getPath("userData"), "models"),
    override: resolveTranscriptionOverride(process.env.KAIPU_TRANSCRIPTION, {
      isPackaged: app.isPackaged,
    }),
  });

  // Screenshots: capture/copy/save IPC handlers.
  // The capture toast after a quiet capture (lazy window; shown on the shot's display).
  const toast = createCaptureToastWindow({
    takeQuietCapture: takeLastQuietCapture,
    peekQuietCapture: peekLastQuietCapture,
    releaseQuietCapture: releaseLastQuietCapture,
    // manual: false — the editor never opened this shot, so it stays off the Continue list.
    // Bound to the workspace the capture started in: after a switch it writes nothing.
    saveToVault: saveFromToast(saveCaptureToWorkspace),
    title: () => screenshotTitle(),
    openSaved: openSavedScreenshot,
    openQuietCapture,
    revealSaved: revealSavedScreenshot,
    readSaved: readSavedScreenshot,
    copyBytes: copyPngToClipboard,
    isRecordingActive: () => (hub?.isActive() || hub?.isPending()) ?? false,
  });
  captureToast = toast;
  registerWorkspaceHandlers({
    busy: () => {
      if (hub?.isActive() || hub?.isPending()) return "recording";
      if (exportActive || hub?.hasOpenWrites()) return "exporting";
      return null;
    },
    dropPendingCaptures: () => {
      toast.dismiss();
      clearLastQuietCapture();
    },
    broadcastLibraryChanged,
  });
  // A bounded wait, before the window: its IPC handlers must exist when the renderer asks. A
  // failure leaves the directory off this session.
  try {
    await startWorkspaceDirectory({ auth, serverUrl: server.origin });
  } catch (error) {
    console.error("[directory] could not start; it stays off this session", error);
  }

  // "Your video is ready" (the main window asks for it after a take, `recording-ready:show`):
  // an action closes it, then shows the main window and lets its renderer navigate.
  recordingReady = createRecordingReadyWindow({
    recordingDisplayId: () => hub?.lastTakeDisplayId() ?? null,
    isMainSender: (sender) => sender === mainWindow?.webContents,
    openInMain: (handOff) => {
      showMainWindow();
      sendToRenderer(IPC_CHANNELS.recordingReadyOpen, handOff);
    },
  });
  screenshotHandlers = registerScreenshotHandlers(
    captureWindowHooks,
    (request) => toast.show(request),
    (target) => void applyRecordTarget(target),
    () => (hub?.isActive() || hub?.isPending()) ?? false,
    async () => (await hub?.screenshotTarget()) ?? null,
    () => showMainWindowAt(`${ROUTES.settings}/recording`),
    allowDuringTake,
  );
  // Pays Vision's first-use compile in the background, once the renderer reports `image-text`.
  startTextRecognitionWarmUp();

  /**
   * Raise the window's minimum size for a screen that cannot reflow, growing the
   * window when it is already smaller, and drop back to the base floor on exit.
   * Shared by the editors and the onboarding takeover — both want the same
   * behaviour with different numbers.
   */
  const setWindowFloor = (active: boolean, minWidth: number, minHeight: number): void => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (!active) {
      mainWindow.setMinimumSize(BASE_MIN_WIDTH, BASE_MIN_HEIGHT);
      return;
    }
    // Never ask for more than the screen can give. On a 1440x900 display an
    // unclamped 1440x900 floor pins the window to the entire desktop, with no
    // room to move it and no way to shrink it.
    const { workArea } = screen.getDisplayMatching(mainWindow.getBounds());
    minWidth = Math.min(minWidth, workArea.width);
    minHeight = Math.min(minHeight, workArea.height);
    mainWindow.setMinimumSize(minWidth, minHeight);
    const bounds = mainWindow.getBounds();
    if (bounds.width < minWidth || bounds.height < minHeight) {
      const size = {
        width: Math.max(bounds.width, minWidth),
        height: Math.max(bounds.height, minHeight),
      };
      mainWindow.setBounds(boundsAroundCenter(bounds, size, workArea), true);
    }
  };

  /**
   * A screen declaring the window it wants. Both numbers matter: the size it
   * should be given, and the size below which it stops working.
   *
   * Order is not arbitrary. The minimum is lowered BEFORE a shrink, or the new
   * size is clamped back up by the old floor and leaving the editor leaves the
   * window editor-sized; it is raised AFTER a grow for the mirror reason.
   *
   * `setBounds(..., true)` animates on macOS, which is what keeps a 1440 -> 900
   * step from looking like a glitch.
   */
  /**
   * Apply the window a screen asks for.
   *
   * Sidebar screens all ask for `main`, and a repeat is a no-op, so navigating
   * between them never resizes: the window is the user's, and each screen lays
   * its content out inside it.
   *
   * An editor is the exception. Entering one remembers the bounds the user had
   * and grows the window; leaving restores exactly those bounds rather than a
   * preset, so an enlarged or carefully placed window survives a visit to the
   * editor.
   */
  let appliedPreset: WindowPresetName | null = null;
  let boundsBeforeEditor: Electron.Rectangle | null = null;

  ipcMain.on(IPC_CHANNELS.windowApplyPreset, (_event, name: WindowPresetName) => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (name === appliedPreset) return;
    const previous = appliedPreset;
    appliedPreset = name;

    const area = screen.getDisplayMatching(mainWindow.getBounds()).workAreaSize;
    const { width, height, minWidth, minHeight, maxWidth, maxHeight } = fitPresetToDisplay(
      WINDOW_PRESETS[name],
      area,
    );
    // Cleared every time, so a limit cannot outlive the screen that set it.
    mainWindow.setMaximumSize(maxWidth ?? 0, maxHeight ?? 0);

    // Leaving an editor: put back what the user had, not what the preset says.
    if (previous !== null && isEditorPreset(previous) && !isEditorPreset(name)) {
      const restore = boundsBeforeEditor;
      boundsBeforeEditor = null;
      mainWindow.setMinimumSize(minWidth, minHeight);
      if (restore) {
        mainWindow.setBounds(restore, true);
        return;
      }
    }

    if (isEditorPreset(name) && !isEditorPreset(previous ?? "main")) {
      boundsBeforeEditor = mainWindow.getBounds();
    }

    // Between two Editor presets (home <-> open image <-> video) the window is
    // already editor-sized and the user may have resized it: never apply the
    // preset's size. A lower floor just lowers the minimum (no shrink); a higher
    // one grows the window to it, which `setWindowFloor` does around the centre.
    if (previous !== null && isEditorPreset(previous) && isEditorPreset(name)) {
      setWindowFloor(true, minWidth, minHeight);
      return;
    }

    // The first screen of the session gets its starting size; after that only an
    // editor changes it, and `main` already matches what is on screen.
    if (previous === null && !isEditorPreset(name)) {
      mainWindow.setMinimumSize(minWidth, minHeight);
      return;
    }
    if (!isEditorPreset(name)) {
      mainWindow.setMinimumSize(minWidth, minHeight);
      return;
    }

    // Growing into an editor: raise the floor after the size, or the old floor
    // would clamp nothing and the new one would fight the resize. Around the
    // window's centre, not from its top-left corner — `setSize` grows only right
    // and down. Leaving restores `boundsBeforeEditor`, position included.
    const current = mainWindow.getBounds();
    const { workArea } = screen.getDisplayMatching(current);
    mainWindow.setBounds(boundsAroundCenter(current, { width, height }, workArea), true);
    mainWindow.setMinimumSize(minWidth, minHeight);
  });

  // Onboarding mode: same treatment for the first-run takeover.
  ipcMain.on(IPC_CHANNELS.windowSetOnboardingMode, (_event, active: boolean) =>
    setWindowFloor(active, ONBOARDING_MIN_WIDTH, ONBOARDING_MIN_HEIGHT),
  );

  // Auto-update (packaged builds only). Silent download; renderer shows a restart banner.
  initAutoUpdater();
  ipcMain.handle(IPC_CHANNELS.updateGetStatus, () => getUpdateStatus());
  ipcMain.handle(IPC_CHANNELS.updateCheck, () => checkForUpdatesNow());
  ipcMain.on(IPC_CHANNELS.updateInstall, () => {
    // Save first, then let `quitAndInstall`'s own quit pass `before-quit` (features/image-editor-canvas).
    void (async () => {
      await sweepQuitGate.waitBeforeUpdateInstall();
      const window = mainWindow;
      if (
        window &&
        !window.isDestroyed() &&
        shouldFlushBeforeQuit({ flushed: closeFlushed, rendererReady })
      ) {
        await closeFlush.settle(window);
        closeFlushed = true;
      }
      await sweepQuitGate.waitBeforeUpdateInstall();
      // No update was ready: nothing quit, so the flag must not outlive this (features/image-editor-canvas).
      if (!installDownloadedUpdate()) closeFlushed = false;
    })();
  });

  // macOS media permissions (onboarding + settings).
  registerPermissionHandlers();

  // Stream local vault files to the renderer for playback (kaipu-media://).
  registerMediaProtocol();

  // Recover takes a failed finalize or a crash left behind, so the first Library list sees
  // them: in every connected workspace, each into its own folder. The OS temp fallback is
  // swept once, into the active one. One lease: "Check and fix files" waits for the sweep.
  void vaultActivity
    .run("recovery", () => recoverStrandedEverywhere())
    .catch((error) => console.error("stranded recording sweep failed", error));

  createWindow();

  // Menu-bar tray + its Capture Panel.
  capturePanel = new CapturePanelWindow();
  // The Admin mode line: who the account is now, and the mode this process launched in.
  const syncTrayAdmin = (): void =>
    setTrayAdmin({
      isAdmin: auth.getAdminSession()?.admin === true,
      effective: launchAdminMode(),
    });
  syncTrayAdmin();
  auth.onAdminChanged(syncTrayAdmin);
  tray = createTray(capturePanel, showMainWindow, getAppSettings().locale, {
    getShortcuts: () => getAppSettings().shortcuts,
    actions: {
      // Each Record item opens the selector in its own mode, as the Record page's chips do
      // (and makes it the last used one). Window opens the thumbnail picker while its
      // overlay mode is off (NIW2-469); a pick there starts the countdown.
      recordScreen: () => triggerRecordSelector("screen"),
      recordArea: () => triggerRecordSelector("frame"),
      recordWindow: () => triggerRecordSelector("window"),
      stopRecording: () => {
        markRecordTiming("tray menu: stop sent to the recorder");
        mainWindow?.webContents.send(IPC_CHANNELS.recordingCommand, "stop");
      },
      takeScreenshot: () => triggerShortcutCapture("captureScreenshot"),
      openLibrary: () => showMainWindowAt(ROUTES.library),
      openSettings: () => showMainWindowAt(ROUTES.settings),
      openAdminMode: () => showMainWindowAt(`${ROUTES.settings}/app`),
    },
  });
  // Load the panel hidden so the first tray click does not pay a cold start. After
  // the main window is ready, not alongside it: the main window's start-up comes
  // first, and the end-to-end suite takes the first window to open as the app.
  mainWindow?.once("ready-to-show", () => capturePanel?.prewarm());
  // The capture overlay's windows too, a little later: "Start recording" opens them, and
  // loading one renderer per display was most of its wait. Held off while a take runs.
  let overlayPrewarm: ReturnType<typeof setTimeout> | null = null;
  mainWindow?.once("ready-to-show", () => {
    if (appShutdown.isQuitting()) return;
    overlayPrewarm = setTimeout(() => {
      overlayPrewarm = null;
      if (appShutdown.isQuitting()) return;
      prewarmCaptureOverlay(() => (hub?.isActive() || hub?.isPending()) ?? false);
      // The countdown's shade window too: it showed only after loading a renderer.
      hub?.prewarmShade();
    }, OVERLAY_PREWARM_AFTER_LAUNCH_MS);
  });

  // Everything pre-loaded above is released on quit, newest first (see shutdown.ts). The
  // pre-loads are what a quit used to trip over: a window loading, or a timer that created
  // one after the quit had already started closing windows.
  appShutdown.register({ name: "recording hub", dispose: () => hub?.dispose() });
  appShutdown.register({ name: "capture overlay", dispose: disposeCaptureOverlay });
  appShutdown.register({ name: "capture toast", dispose: () => captureToast?.destroy() });
  appShutdown.register({ name: "recording ready", dispose: () => recordingReady?.destroy() });
  appShutdown.register({ name: "capture panel", dispose: () => capturePanel?.destroy() });
  appShutdown.register({
    name: "overlay prewarm timer",
    dispose: () => {
      if (overlayPrewarm) clearTimeout(overlayPrewarm);
      overlayPrewarm = null;
    },
  });

  registerAppActivation({
    app,
    platform: process.platform,
    captureInProgress: () => captureWindowHooks.isCapturing(),
    recordingInProgress: () => (hub?.isActive() || hub?.isPending()) ?? false,
    showMainWindow,
  });
});

// "Restart now" (Admin mode): `will-quit` fires only once every window closed, so no guard can
// cancel this quit any more (the main window's close guards run after `before-quit`). Start the
// app again when this process ends.
app.on("will-quit", () => {
  relaunchIfRequested(() => app.relaunch());
});

// Cmd+Q / tray Quit mid-recording would otherwise leave an un-finalized .part in
// tmpdir (no moov box → unplayable) with no recovery flow. Guard it: confirm,
// then run the recorder's normal stop path so what's recorded so far is finalized
// to the vault before the app actually quits. A timeout still quits if the
// renderer is unresponsive, so the app is never wedged open.
app.on("before-quit", (event) => {
  // A second copy quitting at start-up owns nothing: it must not clean up the drag
  // copies, shortcuts or analytics of the copy that is running.
  if (!hasSingleInstanceLock) return;
  if (sweepQuitGate.holdIfPending()) {
    event.preventDefault();
    return;
  }
  if (!quittingWithRecording && hub?.isActive()) {
    event.preventDefault();
    const t = createMainTranslator(getAppSettings().locale);
    const choice = dialog.showMessageBoxSync({
      type: "warning",
      buttons: [t("dialogs.cancel"), t("dialogs.stopAndQuit")],
      defaultId: 0,
      cancelId: 0,
      message: t("dialogs.recordingInProgress"),
      detail: t("dialogs.quitStopsDetail"),
    });
    if (choice !== 1) {
      cancelRelaunchRequest();
      // The quit ends here: the flush it ran for does not stand for the next close or quit.
      closeFlushed = false;
      closeFlush.cancel();
      return;
    }
    quittingWithRecording = true;
    mainWindow?.webContents.send(IPC_CHANNELS.recordingCommand, "stop");
    proceedWhenRecordingStops({
      ipc: ipcMain,
      channel: IPC_CHANNELS.recordingStop,
      timeoutMs: 5000,
      onTimeout: () => hub?.forceReset(),
      proceed: () => app.quit(),
    });
    return;
  }

  // Same hazard as the window close guard, on Cmd+Q / tray Quit: quitting mid-export would
  // leave a `.part` behind. Confirm, cancel the export cleanly, then quit (2 s timeout). With
  // no main window there is no renderer running an export, so just quit.
  if (!quittingWithExport && exportActive && mainWindow) {
    event.preventDefault();
    const t = createMainTranslator(getAppSettings().locale);
    const choice = dialog.showMessageBoxSync({
      type: "warning",
      buttons: [t("dialogs.cancel"), t("dialogs.cancelExportAndQuit")],
      defaultId: 0,
      cancelId: 0,
      message: t("dialogs.exportInProgress"),
      detail: t("dialogs.quitCancelsExportDetail"),
    });
    if (choice !== 1) {
      cancelRelaunchRequest();
      closeFlushed = false;
      closeFlush.cancel();
      return;
    }
    quittingWithExport = true;
    cancelExportThen(() => app.quit());
    return;
  }

  // The same flush as a window close, once the guards agreed: the quit closes the window
  // right after, and the editor's pending edits must be written first. Quit again after it.
  if (
    mainWindow &&
    !mainWindow.isDestroyed() &&
    shouldFlushBeforeQuit({ flushed: closeFlushed, rendererReady })
  ) {
    event.preventDefault();
    flushThenContinue(mainWindow, { quit: true });
    return;
  }

  // Every guard passed: this quit is real, so the main window's close must not hide it.
  isQuitting = true;

  // The app lives in the menu bar — keep the tray reference alive and release it
  // only on quit so the icon isn't garbage-collected. Flush analytics best-effort
  // (fire-and-forget: client already flushes on every capture so nothing is lost).
  unregisterGlobalShortcuts();
  tray?.destroy();
  tray = null;
  transcription?.shutdown();
  shutdownTextRecognitionService();
  void cleanupDragCopiesEverywhere();
  void shutdownMainAnalytics();
  // Then everything the app pre-loaded or holds open, and the deadline behind it. From here
  // Electron only has the main window left to close; the rest was destroyed outright.
  appShutdown.begin();
});

// Quit when all windows are closed on Linux only. macOS keeps the app in the menu
// bar until Cmd+Q; Windows keeps it in the tray until its Quit item.
app.on("window-all-closed", () => {
  if (shouldQuitOnAllWindowsClosed(process.platform)) {
    app.quit();
  }
});
