import React from "react";
import { Outlet, useLocation } from "react-router-dom";
import { SHORTCUT_DEFINITIONS, type ShortcutAction } from "@shared/types";
import { useTranslations } from "@kaipu/i18n";
import { Sidebar } from "./sidebar";
import { useShortcutLabels } from "@renderer/features/shortcuts/use-shortcut-labels";
import { useAppVersion } from "./use-app-version";
import { useWindowPreset } from "./use-window-preset";
import { presetForPath } from "@shared/window-size";
import { ROUTES } from "@shared/routes";
import { EnvBadge } from "./env-badge";
import { ReconcileDialogHost } from "@renderer/features/library/reconcile/reconcile-dialog";
import { PendingSettingsHost } from "@renderer/pages/settings/scope/scope-controls";
import styles from "./app-shell.module.css";
import { uiArea } from "@renderer/lib/ui-area";

/**
 * action → `shortcuts` namespace status-word keys for the status bar, in the order the bar
 * shows them: the two widget keys, the instant capture, then the rescue key. Window is left
 * out on purpose: the bar stays at four hints, and the Shortcuts page lists every binding.
 */
const STATUS_KEY: Partial<
  Record<ShortcutAction, "statusCapture" | "statusRecord" | "statusInstant" | "statusShowApp">
> = {
  captureScreenshot: "statusCapture",
  startRecording: "statusRecord",
  captureInstant: "statusInstant",
  bringToFront: "statusShowApp",
};
const STATUS_BAR_ORDER = Object.keys(STATUS_KEY) as ShortcutAction[];
const STATUS_BAR_DEFINITIONS = STATUS_BAR_ORDER.flatMap((action) =>
  SHORTCUT_DEFINITIONS.filter((def) => def.action === action),
);

/**
 * The video editor runs edge to edge: its panes are separated by rules, not set
 * inside the page padding as cards, so every pixel of the padding goes to the
 * preview (NIW2-611). Every other page, the image editor included, keeps it.
 * (The legacy `/video-editor` path only redirects here, so it needs no rule.)
 */
export function isFullBleedPath(pathname: string): boolean {
  return pathname.startsWith(`${ROUTES.editor}/video/`);
}

/**
 * Main app layout: a fixed icon sidebar plus the active page rendered into <Outlet />,
 * sized by the base window preset — the full-window editors declare their own.
 * with a status bar showing the real (global, rebindable) recording shortcuts.
 * Every sidebar page lives under this shell; the always-on behaviour (hotkeys,
 * banners, the version gate) lives one level up in AppRoot so full-window pages
 * outside the shell keep it (see app/router.tsx).
 */
export function AppShell(): React.JSX.Element {
  const t = useTranslations("shortcuts");
  const shortcuts = useShortcutLabels();
  const version = useAppVersion();
  // Resolved from the route on every navigation, not asked for on each page's
  // mount. The pages mount and unmount under this shell, which does not, so a
  // page that grew the window on mount had nothing to shrink it back when the
  // user navigated away — the editor stranded the window at 1440x900.
  const { pathname } = useLocation();
  useWindowPreset(presetForPath(pathname));

  return (
    <div className={styles.shell}>
      <div className={styles.body}>
        <Sidebar />
        <div className={styles.column}>
          <main className={styles.content} data-full-bleed={isFullBleedPath(pathname) || undefined}>
            <Outlet />
          </main>
        </div>
      </div>
      <div {...uiArea("shell.statusBar")} className={styles.statusBar}>
        <EnvBadge className={styles.statusEnv} />
        {shortcuts &&
          STATUS_BAR_DEFINITIONS.map((def, i) => (
            <React.Fragment key={def.action}>
              {i > 0 && <span className={styles.statusDot}>·</span>}
              <span>
                <kbd>{shortcuts[def.action]}</kbd> {t(STATUS_KEY[def.action]!)}
              </span>
            </React.Fragment>
          ))}
        {version && <span className={styles.statusVersion}>v{version}</span>}
      </div>
      <ReconcileDialogHost />
      {/* A folder that brings its own settings asks once (features/workspace-setting-overrides). */}
      <PendingSettingsHost />
    </div>
  );
}
