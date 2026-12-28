import { isReadOnlyItem } from "@renderer/features/library/read-only-item";
import { parseCursorTrack } from "@shared/cursor-track";
import { canOverlayRecordedCursor } from "@shared/native-capture";
import { cursorLayerData } from "@renderer/features/video-editor/cursor/cursor-model";
import { showToast } from "@renderer/ui/toast-store";
import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "@kaipu/i18n";
import type { LocalRecording } from "@shared/types/library-storage";
import { captureException } from "@renderer/features/analytics";
import type { LibraryVideo } from "@renderer/features/library/types";
import type { VideoExportChoice } from "@renderer/features/video-editor/components/export-sheet";
import {
  CURSOR_COMPOSE_REVISION,
  wholeFingerprint,
} from "@renderer/features/video-editor/export/export-reuse";
import {
  isVideoExportBusy,
  showExportBusyToast,
} from "@renderer/features/video-editor/export/export-runner";
import { probeSource, type SourceProbe } from "@renderer/features/video-editor/export/probe-source";
import { useVideoExport } from "@renderer/features/video-editor/export/use-video-export";
import { createSlideAssetStore } from "@renderer/features/video-editor/slide-assets";
import { initialScene, type VideoScene } from "@renderer/features/video-editor/scene";
import { type DestinationId, destinationOfPreset } from "./destinations";

/** A local recording: the only kind Prepare makes copies of (no screenshots, no GIFs). */
export type PreparableVideo = LibraryVideo & { id: string };

/** The library item as a preparable recording, or null (cloud-only, a screenshot, a GIF). */
export function asPreparable(video: LibraryVideo | undefined): PreparableVideo | null {
  // An evicted recording (synced folders) is not read: the probe would download it.
  return video &&
    video.id !== null &&
    video.kind === "recording" &&
    video.evicted !== "media" &&
    !isReadOnlyItem(video)
    ? { ...video, id: video.id }
    : null;
}

/** A probe the presets can work with: a picture and a duration. */
export function isUsableProbe(probe: SourceProbe | null): probe is SourceProbe {
  return probe !== null && probe.width > 0 && probe.height > 0 && probe.durationSec > 0;
}

/**
 * The scene a Prepare copy exports: one clip over the whole file and, for a take with a webcam
 * file, the face composed where the bubble sat during the take (features/webcam): the layer is
 * seeded from the sidecar's recorded layout.
 */
export function prepareScene(video: PreparableVideo, probe: SourceProbe): VideoScene {
  return initialScene(probe.durationSec, video.webcam ?? null);
}

/**
 * The fingerprint of a Prepare copy (NIW2-576): plain `whole` without a webcam, so the copies
 * already made stay reusable; `whole:<hash of the seeded layer>` with one, so a pre-webcam copy
 * (no face) and an editor export are never offered as this one.
 */
export function prepareFingerprint(scene: VideoScene, editableCursor = false): string {
  const whole = wholeFingerprint(scene.webcam);
  return editableCursor ? `${whole}:${CURSOR_COMPOSE_REVISION}` : whole;
}

export type ProbeState =
  | { status: "idle" | "loading"; probe: null }
  | { status: "ready"; probe: SourceProbe }
  | { status: "error"; probe: null };

/**
 * Reads the recording's size, frame rate and duration from the file (container metadata and a
 * few packets): there is no `<video>` to ask on these pages. Re-reads when the id changes.
 */
export function useSourceProbe(videoId: string | null): ProbeState {
  const [state, setState] = useState<{ id: string | null; probe: ProbeState }>({
    id: null,
    probe: { status: "idle", probe: null },
  });
  useEffect(() => {
    if (!videoId) return;
    let alive = true;
    setState({ id: videoId, probe: { status: "loading", probe: null } });
    void probeSource(videoId).then((result) => {
      if (!alive) return;
      setState({
        id: videoId,
        probe: isUsableProbe(result)
          ? { status: "ready", probe: result }
          : { status: "error", probe: null },
      });
    });
    return () => {
      alive = false;
    };
  }, [videoId]);
  // A probe belongs to one file: a stale one reads as loading while the next is read.
  if (!videoId) return { status: "idle", probe: null };
  return state.id === videoId ? state.probe : { status: "loading", probe: null };
}

export interface PrepareCopyInput {
  video: PreparableVideo;
  probe: SourceProbe;
  choice: VideoExportChoice;
  /**
   * Where the copy is going, for the progress and ready cards. Defaults to the preset's own
   * destination; Email needs saying, since it shares chat's preset.
   */
  destination?: DestinationId;
  /** The copy landed in the library. */
  onSaved?(recording: LocalRecording): void;
}

/**
 * Prepare (NIW2-578, formerly Share, NIW2-218): a copy of the whole recording for one
 * destination. It runs the SAME export worker as the editor with a trivial plan — one clip over
 * the whole file, no overlays, no slides, no zoom — so there is no second pipeline, and the
 * copy is a new library item derived from the recording (features/library-lineage: the recording
 * itself is never touched).
 *
 * `start` returns false, after the "already exporting" toast, while another export runs: one
 * at a time. Otherwise the export runs in the background (export-runner): the progress and
 * ready cards take over, and leaving the page does not stop it.
 */
export function usePrepareCopy(): { start(input: PrepareCopyInput): boolean } {
  const tEditor = useTranslations("videoEditor");
  const videoExport = useVideoExport();
  const { start: startExport } = videoExport;
  const start = useCallback(
    ({ video, probe, choice, destination, onSaved }: PrepareCopyInput): boolean => {
      if (isVideoExportBusy()) {
        showExportBusyToast(tEditor);
        return false;
      }
      const scene = prepareScene(video, probe);
      void (async () => {
        const cursorFree = canOverlayRecordedCursor(video.capture);
        const raw = cursorFree ? await window.electronAPI.loadCursorTrack(video.id) : null;
        const cursor = cursorLayerData(video.capture, raw ? parseCursorTrack(raw) : null);
        if (cursorFree && !cursor)
          throw new Error("Cursor-free recording has no replayable cursor track");
        if (isVideoExportBusy()) {
          showExportBusyToast(tEditor);
          return;
        }
        await startExport({
          cursor,
          scene,
          sourceDurationSeconds: probe.durationSec,
          // The sidecar's webcam: its file is fetched and composed at the recorded layout.
          webcamTrack: video.webcam ?? null,
          sourceId: video.id,
          title: video.title,
          derivedFromAssetId: video.assetId,
          sourceSizeBytes: video.fileSizeBytes,
          videoWidth: probe.width,
          videoHeight: probe.height,
          previewWidth: probe.width,
          slideAssets: createSlideAssetStore(),
          cameraPath: null,
          // A whole-recording copy: nothing is joined to it.
          joined: () => [],
          presetId: choice.presetId,
          framing: choice.framing,
          sourceInfo: probe,
          fingerprint: prepareFingerprint(scene, cursorFree),
          // The progress and ready cards name the place: "Preparing your YouTube copy…".
          destination: destination ?? destinationOfPreset(choice.presetId),
          onSaved: (recording) => {
            try {
              onSaved?.(recording);
            } catch (error) {
              captureException(error, { context: "prepare-saved" });
            }
          },
        });
      })().catch((error) => {
        captureException(error, { context: "prepare-cursor-export" });
        showToast({ message: tEditor("exportError") });
      });
      return true;
    },
    [startExport, tEditor],
  );
  return { start };
}
