import { useCallback, useEffect, useRef, useState } from "react";
import type { LibraryVideo } from "@renderer/features/library/types";
import { registerSwitchFlush } from "@renderer/features/workspaces/prepare-switch";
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
  /** Drop cards that disappeared from a refreshed Library list, keeping the snapshot order. */
  reconcile(videos: readonly LibraryVideo[]): void;
  /** Apply the open session's decisions (also called by the close/switch flush). */
  applyAndClose(): Promise<SweepApplyResult | null>;
  undoBatch(batchId: string): Promise<SweepUndoResult>;
  finalizeBatch(batchId: string): Promise<SweepFinalizeResult>;
  discard(): void;
}

/**
 * Headless Sweep session owner (step 8's screen stays thin): snapshot queue, pure reducer,
 * apply through IPC, and the `registerSwitchFlush` hook so closing the window, quitting or
 * switching workspace applies an open session before the page goes. Uploads are queued by
 * main after the local changes and never awaited here.
 */
export function useSweepSession(): SweepSessionApi {
  const [state, setState] = useState<SweepSessionState | null>(null);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const stateRef = useRef<SweepSessionState | null>(null);
  const sessionRef = useRef<string | null>(null);
  const applyingRef = useRef<Promise<SweepApplyResult | null> | null>(null);

  const setBoth = useCallback((next: SweepSessionState | null) => {
    stateRef.current = next;
    setState(next);
  }, []);

  const applyAndClose = useCallback((): Promise<SweepApplyResult | null> => {
    if (applyingRef.current) return applyingRef.current;
    const current = stateRef.current;
    const decisions = current ? sweepDecisions(current) : [];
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
        return null;
      } finally {
        applyingRef.current = null;
      }
    })();
    applyingRef.current = run;
    return run;
  }, [setBoth]);

  useEffect(
    () =>
      registerSwitchFlush(async () => {
        if (stateRef.current) await applyAndClose();
      }),
    [applyAndClose],
  );

  const open = useCallback(
    async (
      videos: readonly LibraryVideo[],
      options: SweepSessionOptions = {},
    ): Promise<SweepBeginResult> => {
      const id = crypto.randomUUID();
      const result = await window.electronAPI.beginSweep();
      if (!result.ok) return result;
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
      if (!current) return;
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
