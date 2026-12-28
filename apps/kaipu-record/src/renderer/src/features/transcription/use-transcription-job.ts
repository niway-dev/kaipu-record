import { useSyncExternalStore } from "react";
import {
  getSnapshot,
  subscribe,
  type RunningTranscription,
  type StartFailure,
} from "./transcription-job-store";
import { useOptionalWorkspaces } from "@renderer/features/workspaces/workspaces-context";

export interface TranscriptionJobView {
  /** Set only when the running job is this item's. */
  running: RunningTranscription | null;
  /** A job for another item runs, so this item cannot start one now. */
  busyElsewhere: boolean;
  /** The last failure of this item in this session. */
  failure: StartFailure | null;
}

const IDLE_VIEW: TranscriptionJobView = { running: null, busyElsewhere: false, failure: null };

/** What the shared job store says about one item. */
export function useTranscriptionJob(itemId: string | null): TranscriptionJobView {
  const snapshot = useSyncExternalStore(subscribe, getSnapshot);
  const activeWorkspaceId = useOptionalWorkspaces()?.active?.id ?? null;
  if (itemId === null) return IDLE_VIEW;
  const running = snapshot.running;
  // Ids are file stems, so another workspace can hold an item with the same id.
  const sameWorkspace =
    !running?.workspaceId || !activeWorkspaceId || running.workspaceId === activeWorkspaceId;
  const mine = running !== null && running.itemId === itemId && sameWorkspace;
  return {
    running: mine ? running : null,
    busyElsewhere: running !== null && !mine,
    failure: snapshot.failures[itemId] ?? null,
  };
}
