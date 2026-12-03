import { useEffect } from "react";
import { useFlag } from "@renderer/features/analytics/use-flag";

/**
 * Tells main whether the `workspace-directory` flag is on: once per window, then on every change.
 * Main sends nothing to the account's directory until it hears `true` (ADR 0072).
 */
export function useDirectoryFlag(): void {
  const on = useFlag("workspace-directory");
  useEffect(() => {
    void window.electronAPI.workspaceDirectory.setFlag(on).catch(() => undefined);
  }, [on]);
}
