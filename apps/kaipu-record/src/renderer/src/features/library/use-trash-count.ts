import { useEffect, useState } from "react";

export function useTrashCount(): number {
  const [count, setCount] = useState(0);
  useEffect(() => {
    let alive = true;
    let seq = 0;
    let lastWorkspace = window.electronAPI.workspaces?.activeId?.() ?? null;
    const load = async (): Promise<void> => {
      const mine = ++seq;
      try {
        const entries = await window.electronAPI.listTrash();
        if (alive && mine === seq) setCount(entries.length);
      } catch {
        return;
      }
    };
    void load();
    const offLibrary = window.electronAPI.onLibraryChanged(() => void load());
    const offWorkspaces = window.electronAPI.workspaces?.onChanged?.((state) => {
      const switched = lastWorkspace !== null && state.activeId !== lastWorkspace;
      lastWorkspace = state.activeId;
      if (switched) {
        seq += 1;
        setCount(0);
      }
      void load();
    });
    return () => {
      alive = false;
      seq += 1;
      offLibrary();
      offWorkspaces?.();
    };
  }, []);
  return count;
}
