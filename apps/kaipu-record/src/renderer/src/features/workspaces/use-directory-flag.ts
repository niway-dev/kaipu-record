import { useEffect } from "react";
import { useFlagState } from "@renderer/features/analytics/use-flag";

/**
 * Tells main the `workspace-directory` flag once it has resolved, true or false, so a reloaded
 * window still reports a flag that went off while it was away. Before it resolves the value is
 * only the code default, and a `false` sent then could switch another window's `true` off.
 * Main treats the same value again as a no-op, so a mount never re-runs a reconcile.
 */
export function useDirectoryFlag(): void {
  const { value, resolved } = useFlagState("workspace-directory");
  useEffect(() => {
    if (!resolved) return;
    void window.electronAPI.workspaceDirectory.setFlag(value).catch(() => undefined);
  }, [value, resolved]);
}
