import { useCallback, useEffect, useRef, useState } from "react";
import type { StorageUsageResult } from "@shared/types/cloud-storage";

export interface StorageUsageStore {
  result: StorageUsageResult | null;
  refreshing: boolean;
  refresh(): Promise<void>;
}

export function useStorageUsage(accountKey: string | null, enabled = true): StorageUsageStore {
  const [result, setResult] = useState<{
    key: string | null;
    value: StorageUsageResult | null;
  }>({ key: accountKey, value: null });
  const [refreshingState, setRefreshingState] = useState<{
    key: string | null;
    value: boolean;
  }>({ key: accountKey, value: false });
  const generation = useRef(0);
  const keyRef = useRef(accountKey);
  keyRef.current = accountKey;

  const load = useCallback(async (): Promise<void> => {
    const key = keyRef.current;
    if (key === null) return;
    const mine = ++generation.current;
    setRefreshingState({ key, value: true });
    try {
      const next = await window.electronAPI.getStorageUsage();
      if (mine === generation.current) setResult({ key, value: next });
    } catch {
      if (mine === generation.current) setResult({ key, value: { kind: "error" } });
    } finally {
      if (mine === generation.current) setRefreshingState({ key, value: false });
    }
  }, []);

  useEffect(() => {
    if (!enabled || accountKey === null) return;
    generation.current += 1;
    setResult({ key: accountKey, value: null });
    setRefreshingState({ key: accountKey, value: false });
    void load();
  }, [accountKey, enabled, load]);

  return {
    result: result.key === accountKey ? result.value : null,
    refreshing: refreshingState.key === accountKey ? refreshingState.value : false,
    refresh: load,
  };
}
