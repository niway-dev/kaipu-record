import { useEffect, useState } from "react";
import { flagDefault, type FlagName } from "@shared/analytics";
import { flagState, isFlagEnabled, onFlagsChanged } from "./analytics-client";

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

/**
 * Like `useFlag`, plus whether the value was decided by something other than the code default
 * (an override, Admin mode, the ops panel or PostHog). Before that, `value` is only the default.
 */
export function useFlagState(name: FlagName): { value: boolean; resolved: boolean } {
  const platform = window.electronAPI?.platform;
  const read = () => {
    const state = flagState(name, flagDefault(name, platform), platform);
    return { value: state.value, resolved: state.source !== "default" };
  };
  const [state, setState] = useState(read);
  useEffect(() => {
    setState(read());
    return onFlagsChanged(() => setState(read()));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [name, platform]);
  return state;
}
