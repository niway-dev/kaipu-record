import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslations } from "@kaipu/i18n";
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

export interface SweepSessionApi {
  state: SweepSessionState | null;
  sessionId: string | null;
  open(videos: readonly LibraryVideo[], options?: SweepSessionOptions): Promise<SweepBeginResult>;
  dispatch(action: SweepReducerAction): SweepHistoryEntry | null;
  reconcile(videos: readonly LibraryVideo[]): void;
  /** Closes and applies; `trashAsDeleteNow` turns this sweep's Trash choices into Delete now. */
  applyAndClose(options?: { trashAsDeleteNow?: boolean }): Promise<SweepApplyResult | null>;
  undoBatch(batchId: string): Promise<SweepUndoResult>;
  finalizeBatch(batchId: string): Promise<SweepFinalizeResult>;
  discard(): void;
}

export function useSweepSession(): SweepSessionApi {
  const t = useTranslations("library");
  const tRef = useRef(t);
  tRef.current = t;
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
    (options: { trashAsDeleteNow?: boolean } = {}): Promise<SweepApplyResult | null> => {
      if (applyingRef.current) return applyingRef.current;
      const current = stateRef.current;
      const decisions = current
        ? sweepDecisions(current).map((decision) =>
            options.trashAsDeleteNow && decision.action === "trash"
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
      if (stateRef.current) await applyAndClose();
    });
    return () => {
      unregister();
      const session = sessionRef.current;
      if (session) void window.electronAPI.cancelSweepHashes(session);
      if (stateRef.current) void applyAndClose();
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
    (action: SweepReducerAction): SweepHistoryEntry | null => {
      if (applyingRef.current) return null;
      const current = stateRef.current;
      if (!current) return null;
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
