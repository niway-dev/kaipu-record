import { useEffect, useRef } from "react";
import { useFlag } from "@renderer/features/analytics/use-flag";

/**
 * Tells main when the `workspace-directory` flag is on, and when it goes off again. Main starts
 * with the flag off, so a window whose flag is off sends nothing: a `false` sent at mount, before
 * the flag resolved, would switch another window's `true` off and make its next `true` re-run a
 * full reconcile. Main sends nothing to the account's directory until it hears `true` (ADR 0072).
 */
export function useDirectoryFlag(): void {
  const on = useFlag("workspace-directory");
  const told = useRef(false);
  useEffect(() => {
    if (!on && !told.current) return;
    told.current = on;
    void window.electronAPI.workspaceDirectory.setFlag(on).catch(() => undefined);
  }, [on]);
}
