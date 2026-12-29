import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslations } from "@kaipu/i18n";
import { flagDefault } from "@shared/analytics";
import { isFlagEnabled } from "@renderer/features/analytics/analytics-client";
import type { LibraryVideo } from "@renderer/features/library/types";
import { registerSwitchFlush } from "@renderer/features/workspaces/prepare-switch";
import { showToast } from "@renderer/ui/toast-store";
import {
  buildSweepQueue,
  createSweepSession,
  skipMissingSweepItems,
  sweepDecisions,
  sweepReducer,
  type SweepAgeFilter,
  type SweepHistoryEntry,
  type SweepItem,
  type SweepReducerAction,
  type SweepSessionState,
} from "@shared/sweep-session";
import type {
  SweepApplyResult,
  SweepBeginResult,
  SweepFinalizeResult,
  SweepUndoResult,
} from "@shared/types/library-sweep";
import { sweepItemFromVideo } from "./sweep-candidate";

export interface SweepSessionOptions {
  age?: SweepAgeFilter;
  now?: number;
}

export type SweepApplyCause = "unmount" | "flush";

export interface UseSweepSessionOptions {
  onApplied?: (result: SweepApplyResult, cause: SweepApplyCause) => void;
}

export interface SweepApplyOptions {
  trashAsDeleteNow?: boolean;
  cause?: SweepApplyCause | "manual";
}

export interface SweepSessionApi {
  state: SweepSessionState | null;
  sessionId: string | null;
  open(videos: readonly LibraryVideo[], options?: SweepSessionOptions): Promise<SweepBeginResult>;
  dispatch(action: SweepReducerAction, expectedAssetId?: string): SweepHistoryEntry | null;
  reconcile(videos: readonly LibraryVideo[]): void;
  /** Closes and applies; `trashAsDeleteNow` turns this sweep's Trash choices into Delete now. */
  applyAndClose(options?: SweepApplyOptions): Promise<SweepApplyResult | null>;
  undoBatch(batchId: string): Promise<SweepUndoResult>;
  finalizeBatch(batchId: string): Promise<SweepFinalizeResult>;
  discard(): void;
}

export function useSweepSession(options: UseSweepSessionOptions = {}): SweepSessionApi {
  const t = useTranslations("library");
  const tRef = useRef(t);
  tRef.current = t;
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const flagOnNow = (): boolean =>
    isFlagEnabled("library-sweep", flagDefault("library-sweep", window.electronAPI?.platform));
  const wasEnabledRef = useRef(false);
  if (flagOnNow()) wasEnabledRef.current = true;
  const [state, setState] = useState<SweepSessionState | null>(null);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const stateRef = useRef<SweepSessionState | null>(null);
  const sessionRef = useRef<string | null>(null);
  const applyingRef = useRef<Promise<SweepApplyResult | null> | null>(null);

  const setBoth = useCallback((next: SweepSessionState | null) => {
    stateRef.current = next;
    setState(next);
  }, []);

  const applyAndClose = useCallback(
    (applyOptions: SweepApplyOptions = {}): Promise<SweepApplyResult | null> => {
      if (applyingRef.current) return applyingRef.current;
      const current = stateRef.current;
      const decisions = current
        ? sweepDecisions(current).map((decision) =>
            applyOptions.trashAsDeleteNow && decision.action === "trash"
              ? { ...decision, action: "deleteNow" as const }
              : decision,
          )
        : [];
      const session = sessionRef.current;
      if (!current || decisions.length === 0) {
        setBoth(null);
        sessionRef.current = null;
        setSessionId(null);
        if (session) void window.electronAPI.cancelSweepHashes(session);
        return Promise.resolve(null);
      }
      const run = (async (): Promise<SweepApplyResult | null> => {
        try {
          const result = await window.electronAPI.applySweep(decisions);
          setBoth(null);
          sessionRef.current = null;
          setSessionId(null);
          if (session) void window.electronAPI.cancelSweepHashes(session);
          if (applyOptions.cause === "unmount" || applyOptions.cause === "flush") {
            optionsRef.current.onApplied?.(result, applyOptions.cause);
          }
          return result;
        } catch (error) {
          console.error("sweep: apply failed", error);
          showToast({ message: tRef.current("errorSweepApply") });
          return null;
        } finally {
          applyingRef.current = null;
        }
      })();
      applyingRef.current = run;
      return run;
    },
    [setBoth],
  );

  useEffect(() => {
    const unregister = registerSwitchFlush(async () => {
      if (stateRef.current) await applyAndClose({ cause: "flush" });
    });
    return () => {
      unregister();
      const session = sessionRef.current;
      if (wasEnabledRef.current && !flagOnNow()) {
        if (applyingRef.current) return;
        if (session) void window.electronAPI.cancelSweepHashes(session);
        sessionRef.current = null;
        stateRef.current = null;
        return;
      }
      if (session) void window.electronAPI.cancelSweepHashes(session);
      if (stateRef.current) void applyAndClose({ cause: "unmount" });
    };
  }, [applyAndClose]);

  const open = useCallback(
    async (
      videos: readonly LibraryVideo[],
      options: SweepSessionOptions = {},
    ): Promise<SweepBeginResult> => {
      const hasPendingDecisions = (): boolean => {
        const current = stateRef.current;
        return current !== null && sweepDecisions(current).length > 0;
      };
      if (applyingRef.current || hasPendingDecisions()) return { ok: false, reason: "busy" };
      const id = crypto.randomUUID();
      const result = await window.electronAPI.beginSweep();
      if (!result.ok) return result;
      if (applyingRef.current || hasPendingDecisions()) {
        void window.electronAPI.cancelSweepHashes(id);
        return { ok: false, reason: "busy" };
      }
      const candidates = videos
        .map(sweepItemFromVideo)
        .filter((item): item is SweepItem => item !== null);
      const queue = buildSweepQueue(candidates, {
        age: options.age ?? 30,
        now: options.now ?? Date.now(),
      });
      sessionRef.current = id;
      setSessionId(id);
      setBoth(createSweepSession(queue));
      return result;
    },
    [setBoth],
  );

  const dispatch = useCallback(
    (action: SweepReducerAction, expectedAssetId?: string): SweepHistoryEntry | null => {
      if (applyingRef.current) return null;
      const current = stateRef.current;
      if (!current) return null;
      if (expectedAssetId !== undefined && current.items[0]?.assetId !== expectedAssetId) {
        return null;
      }
      const result = sweepReducer(current, action);
      if (result.ignored) return null;
      setBoth(result.state);
      return result.moved;
    },
    [setBoth],
  );

  const reconcile = useCallback(
    (videos: readonly LibraryVideo[]) => {
      const current = stateRef.current;
      if (!current || applyingRef.current) return;
      const live = new Set(videos.map((video) => video.assetId));
      const next = skipMissingSweepItems(current, live);
      if (next !== current) setBoth(next);
    },
    [setBoth],
  );

  const undoBatch = useCallback(async (batchId: string): Promise<SweepUndoResult> => {
    return window.electronAPI.undoSweep(batchId);
  }, []);

  const finalizeBatch = useCallback(async (batchId: string): Promise<SweepFinalizeResult> => {
    return window.electronAPI.finalizeSweep(batchId);
  }, []);

  const discard = useCallback(() => {
    if (applyingRef.current) return;
    const session = sessionRef.current;
    if (session) void window.electronAPI.cancelSweepHashes(session);
    sessionRef.current = null;
    setSessionId(null);
    setBoth(null);
  }, [setBoth]);

  return {
    state,
    sessionId,
    open,
    dispatch,
    reconcile,
    applyAndClose,
    undoBatch,
    finalizeBatch,
    discard,
  };
}
