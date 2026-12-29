import { useEffect, useState } from "react";

/**
 * How many items are in Kaipu's Trash, for the rail badge (features/library-trash). Main's
 * `listTrash` returns only `trash`-kind entries in state `trashed`, so an `immediate-delete`
 * entry never counts. Re-reads when the vault changes or the workspace switches; a failed read
 * keeps the last count instead of hiding items that are still there.
 */
export function useTrashCount(): number {
  const [count, setCount] = useState(0);
  useEffect(() => {
    let alive = true;
    const load = async (): Promise<void> => {
      try {
        const entries = await window.electronAPI.listTrash();
        if (alive) setCount(entries.length);
      } catch {
        // Keep the last known count.
      }
    };
    void load();
    const offLibrary = window.electronAPI.onLibraryChanged(() => void load());
    const offWorkspaces = window.electronAPI.workspaces?.onChanged?.(() => void load());
    return () => {
      alive = false;
      offLibrary();
      offWorkspaces?.();
    };
  }, []);
  return count;
}
