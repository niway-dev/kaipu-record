import { useEffect, useState } from "react";
import { FLAG_DEFAULTS, type FlagName } from "@shared/analytics";
import { flagState, isFlagEnabled, onFlagsChanged } from "./analytics-client";

/**
 * Read a PostHog feature flag reactively. Returns the flag's documented default
 * (`FLAG_DEFAULTS`) until the SDK resolves — so behavior is deterministic offline
 * and re-renders once flags load or change.
 */
export function useFlag(name: FlagName): boolean {
  const [value, setValue] = useState<boolean>(() => isFlagEnabled(name, FLAG_DEFAULTS[name]));
  useEffect(() => {
    setValue(isFlagEnabled(name, FLAG_DEFAULTS[name]));
    return onFlagsChanged(() => setValue(isFlagEnabled(name, FLAG_DEFAULTS[name])));
  }, [name]);
  return value;
}

/**
 * Like `useFlag`, plus whether the value was decided by something other than the code default
 * (an override, Admin mode or PostHog). Before that, `value` is only the default.
 */
export function useFlagState(name: FlagName): { value: boolean; resolved: boolean } {
  const read = () => {
    const state = flagState(name, FLAG_DEFAULTS[name]);
    return { value: state.value, resolved: state.source !== "default" };
  };
  const [state, setState] = useState(read);
  useEffect(() => {
    setState(read());
    return onFlagsChanged(() => setState(read()));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [name]);
  return state;
}
