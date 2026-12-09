import { useCallback, useRef, useSyncExternalStore } from "react";
import type { AppSettings } from "@shared/types";
import { useSettings } from "@renderer/features/settings/settings-store";
import { resolveActiveModel } from "./active-model";
import {
  STARTABLE,
  transcribeControlState,
  type TranscribeControlState,
} from "./transcribe-control";
import {
  cancelRunningTranscription,
  getSnapshot,
  startTranscription,
  subscribe,
  type StartOutcome,
} from "./transcription-job-store";
import { useOptionalWorkspaces } from "@renderer/features/workspaces/workspaces-context";
import { useTranscriptionJob } from "./use-transcription-job";
import { useTranscriptionStatus, type TranscriptionStatusApi } from "./use-transcription-status";

const pickPreferredModelId = (settings: AppSettings): string | null =>
  settings.transcriptionModelId;

export interface TranscribeControlItem {
  id: string;
  assetId: string;
  /** `null` when the recording has no local media to decode. */
  mediaUrl: string | null;
  durationMs: number;
  /** Non-null when a transcript file exists; supplied by the Library list. */
  transcribedAt: number | null;
  /** `true` when the caller has read that a transcript file exists and has no timestamp for it. */
  hasTranscript?: boolean;
  /**
   * `true` when the caller has read that the transcript is out of date. A job that finished this
   * session then proves nothing about the current content, so the control reads as if there were
   * no transcript: a failure shows and a retry stays possible.
   */
  transcriptStale?: boolean;
}

export interface TranscribeControl {
  state: TranscribeControlState;
  /**
   * Starts a job when the control allows it; resolves `null` and does nothing otherwise.
   * `automatic` marks a job the app starts by itself, so main can keep its loop guard.
   */
  start(options?: { automatic?: boolean }): Promise<StartOutcome | null>;
  /**
   * `true` when an automatic start would run now: the control is free (idle, or done with a job
   * this session) and nothing blocks a new job (another job, a download, a missing model).
   */
  canStartAutomatically: boolean;
  cancel(): void;
  /**
   * The model status this control reads, with its download, cancel and refresh calls, so the
   * download offer a control opens changes the same state the control shows.
   */
  offer: TranscriptionStatusApi;
  /**
   * The model the next start uses and whose download state the control shows: the user's pick
   * when installed, else the default, else any installed, downloading or failed one. A job that
   * is already running keeps the model it started with. `null` until the status arrives.
   * Optional so a stand-in control built by a test need not set it.
   */
  activeModelId?: string | null;
}

/**
 * The Transcribe control of one video. This hook never reads the transcript file itself: a list
 * of cards must not read one file per card. Existence comes from the item's `transcribedAt`, or
 * from `hasTranscript` when the caller has already read the file (the editor does), plus jobs
 * finished in this session. So it never yields `stale` or `invalid`; a caller that has read the
 * transcript passes those to `transcribeControlState` itself.
 */
export function useTranscribeControl(item: TranscribeControlItem): TranscribeControl {
  // A video with no local media shows no control, so it never needs the engine status.
  const offer = useTranscriptionStatus({ enabled: item.mediaUrl !== null });
  const { status } = offer;
  const { running, busyElsewhere, failure } = useTranscriptionJob(item.id);
  const activeWorkspaceId = useOptionalWorkspaces()?.active?.id ?? null;
  const doneThisSession = useSyncExternalStore(
    subscribe,
    () => (getSnapshot().doneCounts[item.id] ?? 0) > 0,
  );

  const preferredModelId = useSettings(pickPreferredModelId);
  const activeModel = resolveActiveModel(status, preferredModelId);
  const activeModelId = activeModel?.id ?? null;
  const input = {
    hasLocalMedia: item.mediaUrl !== null,
    availability: status?.availability ?? null,
    activeModelReady: status ? activeModel?.status.state === "ready" : null,
    downloading: activeModel?.status.state === "downloading",
    transcript:
      item.transcriptStale !== true &&
      (item.transcribedAt !== null || item.hasTranscript === true || doneThisSession)
        ? "ready"
        : "none",
    running,
    busyElsewhere,
    failure,
  } as const;
  const state = transcribeControlState(input);
  // `done` ranks above the states that block a new job, so ask what the control would be with no
  // transcript at all: only `idle` means nothing stands in the way.
  const canStartAutomatically =
    (state.kind === "idle" || state.kind === "done") &&
    transcribeControlState({ ...input, transcript: "none" }).kind === "idle";

  // `start` reads the latest values at call time so a click handler captured before a render
  // cannot start a job from a state that has since changed.
  const latest = useRef({
    state,
    canStartAutomatically,
    item,
    modelId: activeModelId,
    workspaceId: activeWorkspaceId,
  });
  latest.current = {
    state,
    canStartAutomatically,
    item,
    modelId: activeModelId,
    workspaceId: activeWorkspaceId,
  };

  const start = useCallback(
    async (options?: { automatic?: boolean }): Promise<StartOutcome | null> => {
      const {
        state: current,
        canStartAutomatically: free,
        item: target,
        modelId,
        workspaceId,
      } = latest.current;
      // An automatic start may also follow a job that finished this session: the media can have
      // been replaced since, and main's own guard decides whether this content may run again.
      const startable = options?.automatic === true ? free : STARTABLE.has(current.kind);
      if (!startable || modelId === null || target.mediaUrl === null) return null;
      return startTranscription({
        itemId: target.id,
        assetId: target.assetId,
        modelId,
        mediaUrl: target.mediaUrl,
        durationMs: target.durationMs,
        ...(workspaceId ? { workspaceId } : {}),
        ...(options?.automatic ? { automatic: true } : {}),
      });
    },
    [],
  );

  const cancel = useCallback((): void => {
    if (latest.current.state.kind === "running") cancelRunningTranscription();
  }, []);

  return { state, start, cancel, offer, canStartAutomatically, activeModelId };
}
