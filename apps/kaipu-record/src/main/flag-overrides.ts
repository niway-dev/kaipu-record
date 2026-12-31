import type { WebPreferences } from "electron";
import { adminModeArg } from "@shared/admin-mode";
import { serverContextArg } from "@shared/server-context";
import { applyFlagOverride, flagOverridesArg, type FlagOverrides } from "@shared/flag-overrides";
import { opsFlagsArg } from "@shared/ops-flags";
import { launchAdminMode } from "./admin-mode";
import { launchOpsFlags } from "./ops-flags";
import { launchServer } from "./servers/launch";

let active: FlagOverrides = {};

type OverridesListener = (overrides: FlagOverrides) => void;
const listeners = new Set<OverridesListener>();

/** Called with the new overrides each time `changeFlagOverride` changes them. */
export function onActiveFlagOverridesChanged(listener: OverridesListener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Set once at startup, before any window exists. */
export function setActiveFlagOverrides(overrides: FlagOverrides): void {
  active = overrides;
}

export function activeFlagOverrides(): FlagOverrides {
  return active;
}

/**
 * Pin (`true`/`false`) or clear (`null`) one flag while the app runs: the Developer page toggle.
 * Windows created later get the new overrides as their launch argument; the listeners (main
 * broadcasts to the windows already open) hear about it here. Does nothing in a packaged build,
 * for an unknown flag or for a non-boolean value. Returns the overrides now active.
 */
export function changeFlagOverride(
  name: string,
  value: unknown,
  opts: { isPackaged: boolean },
): FlagOverrides {
  const next = applyFlagOverride(active, name, value, opts);
  if (JSON.stringify(next) === JSON.stringify(active)) return active;
  active = next;
  for (const listener of listeners) listener(active);
  return active;
}

/**
 * `webPreferences` for a window that loads the renderer: passes the launch arguments to its
 * preload, keeping any `additionalArguments` the window already had. Four things ride
 * here, and EVERY window must take them so main and all renderers agree for the whole session:
 * the active feature-flag overrides, the launch mode (`--kaipu-admin-mode=1` in Admin mode,
 * features/admin-mode), what ops decided at launch and the server this run talks to
 * (features/server-profiles).
 */
export function withFlagOverrides(webPreferences: WebPreferences): WebPreferences {
  const extra: string[] = [serverContextArg(launchServer())];
  if (Object.keys(active).length > 0) extra.push(flagOverridesArg(active));
  if (launchAdminMode()) extra.push(adminModeArg(true));
  const opsFlags = launchOpsFlags();
  if (Object.keys(opsFlags).length > 0) extra.push(opsFlagsArg(opsFlags));
  return {
    ...webPreferences,
    additionalArguments: [...(webPreferences.additionalArguments ?? []), ...extra],
  };
}
