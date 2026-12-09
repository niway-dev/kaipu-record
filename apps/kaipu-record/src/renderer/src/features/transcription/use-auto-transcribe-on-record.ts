import { useEffect, useRef } from "react";
import type { LocalRecording } from "@shared/types";
import { mediaUrl } from "@renderer/lib/media-url";
import {
  subscribeRecordingComplete,
  type RecordingCompleteMeta,
} from "@renderer/features/recording/recorder-store";
import { getSettingsSnapshot, loadSettings } from "@renderer/features/settings/settings-store";
import { useOptionalWorkspaces } from "@renderer/features/workspaces/workspaces-context";
import { resolveActiveModel } from "./active-model";
import { getSnapshot, startTranscription } from "./transcription-job-store";

/** A take shorter than this carries no speech worth a job. */
export const MIN_AUTO_TRANSCRIBE_MS = 500;

/**
 * Starts transcribing a recording that just finished, when every gate passes, and says whether
 * it did. It only ever starts a job on a model that is already installed: it never opens a
 * dialog and never asks main to download anything. Each gate returns `false` on its own so the
 * cheap ones run first (a take without audio never reaches the status request).
 *
 * The status is asked of main every time rather than remembered: main answers from a cache of
 * the engine probe, and a model deleted in Settings must stop the next take at once.
 */
export async function maybeAutoTranscribeRecording(
  recording: LocalRecording,
  meta: RecordingCompleteMeta | undefined,
  workspaceId?: string,
): Promise<boolean> {
  if (recording.kind !== "recording") return false;
  if (meta?.hadAudioInput !== true || meta.durationMs < MIN_AUTO_TRANSCRIBE_MS) return false;

  const settings = getSettingsSnapshot() ?? (await loadSettings().catch(() => null));
  if (settings?.autoTranscribeRecordings === false) return false;

  // Another job in this window: skip, never queue. The user can still press Transcribe later.
  if (getSnapshot().running !== null) return false;

  const status = await window.electronAPI.getTranscriptionStatus().catch(() => null);
  if (status === null || status.availability.status !== "available" || status.job !== null) {
    return false;
  }

  const activeModel = resolveActiveModel(status, settings?.transcriptionModelId ?? null);
  if (activeModel === null || activeModel.status.state !== "ready") return false;

  void startTranscription({
    itemId: recording.id,
    assetId: recording.assetId,
    ...(workspaceId ? { workspaceId } : {}),
    modelId: activeModel.id,
    mediaUrl: mediaUrl("recording", recording.id),
    durationMs: Math.round(meta.durationMs),
    automatic: true,
  }).catch(() => undefined);
  return true;
}

/**
 * Mounted once in `AppRoot`, which outlives every page: a recording that finishes while the
 * user is on any route, or already opening the editor, still starts its job. The workspace is
 * read from a ref at the moment the recording completes, so a switch since mount is honored
 * without re-subscribing.
 */
export function useAutoTranscribeOnRecord(): void {
  const workspaceId = useOptionalWorkspaces()?.active?.id;
  const workspaceRef = useRef(workspaceId);
  workspaceRef.current = workspaceId;

  useEffect(
    () =>
      subscribeRecordingComplete((recording, meta) => {
        void maybeAutoTranscribeRecording(recording, meta, workspaceRef.current);
      }),
    [],
  );
}
