import { app, Menu, nativeImage, type NativeImage, Tray } from "electron";
import trayIconPath from "../../resources/tray-screenshot.png?asset";
import trayWindowsIconPath from "../../resources/tray-windows-screenshot.ico?asset";
import { createMainTranslator } from "@kaipu/i18n/main";
import type { Locale } from "@kaipu/i18n";
import type { CapturePanelWindow } from "./capture-panel-window";
import { buildTrayMenuTemplate, type TrayMenuActions } from "./tray-menu";
import type { ShortcutSettings } from "@shared/types";
import { trayIconFor, type TrayIconFile } from "./tray-icon";

/**
 * Creates the menu-bar tray icon.
 *  - Left click  → toggle the Capture Panel anchored to the tray.
 *  - Right click → context menu (Open, Record submenu, Stop while recording,
 *    screenshot, Library, Settings, Quit), translated. See `tray-menu.ts`.
 *
 * On macOS each icon is a monochrome black+alpha template image;
 * `setTemplateImage(true)` lets macOS recolor it for light/dark menu bars
 * automatically. Windows does not recolor tray icons, so it gets light-glyph
 * .ico files instead (see `tray-icon.ts`).
 *
 * The icon is always the viewfinder glyph (the fox inside capture corners): it
 * stands for every capture, video or screenshot, so the tray no longer switches
 * by mode. The record glyph's small dot read as a notification badge at 16 px.
 *
 * The context menu is rebuilt on locale change (see `rebuildTrayMenu`) — native
 * menu labels can't be mutated in place.
 */

let showMain: (() => void) | null = null;
let contextMenu: Menu | null = null;

const TRAY_ICON_PATHS: Record<TrayIconFile, string> = {
  "tray-screenshot.png": trayIconPath,
  "tray-windows-screenshot.ico": trayWindowsIconPath,
};

/** The tray image for this platform, marked as a template where macOS wants one. */
function loadTrayIcon(): NativeImage {
  const { file, template } = trayIconFor(process.platform);
  const icon = nativeImage.createFromPath(TRAY_ICON_PATHS[file]);
  if (template) icon.setTemplateImage(true);
  return icon;
}

/** What the menu needs from main: the things it triggers and the live bindings. */
export interface TrayMenuDeps {
  actions: Omit<TrayMenuActions, "open" | "quit">;
  getShortcuts: () => ShortcutSettings;
}

let menuDeps: TrayMenuDeps | null = null;
let currentLocale: Locale = "en";
let recording = false;
let countingDown = false;
let admin: { isAdmin: boolean; effective: boolean } = { isAdmin: false, effective: false };

function buildContextMenu(locale: Locale): Menu {
  const t = createMainTranslator(locale);
  const deps = menuDeps;
  const noop = (): void => {};
  return Menu.buildFromTemplate(
    buildTrayMenuTemplate({
      labels: {
        open: t("tray.open"),
        record: t("tray.record"),
        recordScreen: t("tray.recordScreen"),
        recordArea: t("tray.recordArea"),
        recordWindow: t("tray.recordWindow"),
        stopRecording: t("tray.stopRecording"),
        cancelCountdown: t("tray.cancelCountdown"),
        takeScreenshot: t("tray.takeScreenshot"),
        library: t("tray.library"),
        settings: t("tray.settings"),
        adminMode: t("tray.adminMode"),
        quit: t("tray.quit"),
      },
      actions: {
        open: () => showMain?.(),
        quit: () => app.quit(),
        recordScreen: deps?.actions.recordScreen ?? noop,
        recordArea: deps?.actions.recordArea ?? noop,
        recordWindow: deps?.actions.recordWindow ?? noop,
        stopRecording: deps?.actions.stopRecording ?? noop,
        takeScreenshot: deps?.actions.takeScreenshot ?? noop,
        openLibrary: deps?.actions.openLibrary ?? noop,
        openSettings: deps?.actions.openSettings ?? noop,
        // Electron flips a checkbox item's `checked` on every click, and this menu is cached:
        // rebuild it so the check keeps saying which mode this process runs in.
        openAdminMode: () => {
          (deps?.actions.openAdminMode ?? noop)();
          contextMenu = buildContextMenu(currentLocale);
        },
      },
      shortcuts: deps?.getShortcuts() ?? ({} as ShortcutSettings),
      recording,
      countingDown,
      admin,
    }),
  );
}

/**
 * Tell the tray whether a recording is active (or paused). Rebuilds the menu only
 * on a change: the hub reports every status flip and timer tick.
 */
export function setTrayRecording(active: boolean): void {
  if (active === recording) return;
  recording = active;
  contextMenu = buildContextMenu(currentLocale);
}

/** Tell the tray a take is pending (countdown or acquiring). Rebuilds only on a change. */
export function setTrayCountdown(pending: boolean): void {
  if (pending === countingDown) return;
  countingDown = pending;
  contextMenu = buildContextMenu(currentLocale);
}

/**
 * Tell the tray who the account is and which mode this process runs in (features/admin-mode).
 * Rebuilds the menu only on a change, and not before the tray exists (the first build reads this
 * state).
 */
export function setTrayAdmin(next: { isAdmin: boolean; effective: boolean }): void {
  if (next.isAdmin === admin.isAdmin && next.effective === admin.effective) return;
  admin = next;
  if (contextMenu) contextMenu = buildContextMenu(currentLocale);
}

export function createTray(
  panel: CapturePanelWindow,
  showMainWindow: () => void,
  initialLocale: Locale,
  deps: TrayMenuDeps,
): Tray {
  menuDeps = deps;
  currentLocale = initialLocale;
  const tray = new Tray(loadTrayIcon());
  showMain = showMainWindow;
  tray.setToolTip("Kaipu Record");

  tray.on("click", () => panel.toggle(tray.getBounds()));

  contextMenu = buildContextMenu(initialLocale);
  tray.on("right-click", () => {
    if (contextMenu) tray.popUpContextMenu(contextMenu);
  });

  return tray;
}

/** Rebuild the tray context menu in a new language. Safe to call before createTray (no-op). */
export function rebuildTrayMenu(locale: Locale): void {
  currentLocale = locale;
  contextMenu = buildContextMenu(locale);
}
