import { useEffect, useState } from "react";
import { flagDefault, type FlagName } from "@shared/analytics";
import { isFlagEnabled, onFlagsChanged } from "./analytics-client";

/**
 * Read a PostHog feature flag reactively. Returns the flag's documented default on this
 * platform (`flagDefault`) until the SDK resolves — so behavior is deterministic offline
 * and re-renders once flags load or change.
 */
export function useFlag(name: FlagName): boolean {
  const platform = window.electronAPI?.platform;
  const [value, setValue] = useState<boolean>(() =>
    isFlagEnabled(name, flagDefault(name, platform)),
  );
  useEffect(() => {
    setValue(isFlagEnabled(name, flagDefault(name, platform)));
    return onFlagsChanged(() => setValue(isFlagEnabled(name, flagDefault(name, platform))));
  }, [name, platform]);
  return value;
}
