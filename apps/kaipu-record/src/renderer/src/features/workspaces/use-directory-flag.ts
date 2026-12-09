import { useEffect, useRef } from "react";
import { useFlagState } from "@renderer/features/analytics/use-flag";

/**
 * Reports the `workspace-directory` flag to main. When it reports and when it goes off: see
 * "Flags that main also reads" in `desktop/analytics-and-flags.mdx`.
 */
export function useDirectoryFlag(): void {
  const { value, resolved } = useFlagState("workspace-directory");
  const reportedOn = useRef(false);
  useEffect(() => {
    if (!resolved && !reportedOn.current) return;
    reportedOn.current = value;
    void window.electronAPI.workspaceDirectory.setFlag(value).catch(() => undefined);
  }, [value, resolved]);
}
