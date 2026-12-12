import { DEFAULT_CURSOR, type CursorSettings } from "./cursor/cursor-model";
import type { MutedRange } from "./audio-edits";
/**
 * Video-editor scene model. All overlay geometry is normalized 0–1 of the VIDEO frame
 * (same convention as screenshot annotations); all times are seconds. Overlays are
 * anchored to TIMELINE time (the edited result), not source time — see the design spec.
 * Zoom segments and redactions (v2) are the exception: they are anchored to SOURCE time
 * — see plans/video-editor-v2/06.
 */
import { ZOOM_DEFAULTS, type ZoomSegment } from "./zoom/zoom-model";
import type { Redaction } from "./privacy/redaction";
import { seedWebcamScene, type WebcamScene } from "./webcam/webcam-model";
import { DEFAULT_BACKGROUND, type VideoBackground } from "./background";
import type { WebcamTrackMeta } from "@shared/webcam-track";

export interface ClipItem {
  id: string;
  kind: "clip";
  /** Seconds into the source recording. */
  sourceStart: number;
  /** Exclusive end, always > sourceStart. */
  sourceEnd: number;
}

export interface SlideItem {
  id: string;
  kind: "slide";
  /** Image stored as an edit-session asset in the vault (plan 06 persists it). */
  assetId: string;
  /** Seconds the image is held on screen. */
  duration: number;
  naturalWidth: number;
  naturalHeight: number;
}

export type TrackItem = ClipItem | SlideItem;

/**
 * What a floating item is tied to. A join or an insert shifts the recording, so a timeline
 * time would end up over another moment: the item follows the footage under its start
 * (features/video-editor-timeline). `resolveAnchor` in timeline.ts turns it back into a timeline
 * time.
 */
export type MediaAnchor =
  | { kind: "source"; time: number } // seconds into the recording, inside a clip
  | { kind: "item"; itemId: string; offset: number }; // seconds into a slide of the sequence

/** Centre and width of a floating item, as 0–1 of the picture (the webcam layer's space). */
export interface MediaBox {
  x: number;
  y: number;
  width: number;
}

/** A floating image over the Clips sequence: a box in the frame, a stacking order, fades. */
export interface ImageMediaItem {
  id: string;
  kind: "image";
  /** Stored exactly as a slide's asset is, in the same asset store. */
  assetId: string;
  naturalWidth: number;
  naturalHeight: number;
  anchor: MediaAnchor;
  /** Timeline seconds; the end is clamped to the end of the timeline when drawn. */
  duration: number;
  box: MediaBox;
  /** Unique within the scene; higher is in front. */
  z: number;
  fadeInMs: number;
  fadeOutMs: number;
}

interface OverlayBase {
  id: string;
  /** Visibility window in timeline seconds. */
  start: number;
  end: number;
  color: string;
}

export interface BoxOverlay extends OverlayBase {
  kind: "box";
  x: number;
  y: number;
  w: number;
  h: number;
  stroke: number;
  seed: number;
}

export interface ArrowOverlay extends OverlayBase {
  kind: "arrow";
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  stroke: number;
  seed: number;
}

export interface TextOverlay extends OverlayBase {
  kind: "text";
  x: number;
  y: number;
  text: string;
  /** Index into TEXT_PX — the XS/S/M/L presets. Superseded by `fontPx` when set. */
  size: number;
  /**
   * Wrap width in normalized units, set by dragging a side. The text reflows by
   * words to fit it, so the BOX governs the text rather than the other way round.
   * Absent = auto width: break only where the user pressed Enter.
   */
  width?: number;
  /**
   * Free font size in px, set by dragging a corner. Wins over `size`, which is why a
   * corner drag is continuous instead of snapping between four levels; the size
   * control reads "Custom" while it is set and clearing it returns to the presets.
   */
  fontPx?: number;
}

export type VideoOverlay = BoxOverlay | ArrowOverlay | TextOverlay;

export type { MutedRange } from "./audio-edits";

/** A Library recording joined into the sequence after the opened one
 * (features/video-editor-timeline). */
export interface SceneSource {
  /** Scene-local id (`newId()`). */
  id: string;
  /** Library identity; survives renames. */
  assetId: string;
  /** Label snapshot; also names the recording when its file is missing. */
  title: string;
  /** Start of its range on the source axis; fixed once assigned. */
  offset: number;
  durationSeconds: number;
  /** Capture size in px; 0 = unknown. */
  width: number;
  height: number;
}

export interface VideoScene {
  cursor?: CursorSettings;
  /** The main track in playback order; uncovered source footage is deleted footage. */
  items: TrackItem[];
  overlays: VideoOverlay[];
  /** Source-anchored, sorted by start, never overlapping. */
  zoomSegments: ZoomSegment[];
  /** Source-anchored privacy regions; may overlap. */
  redactions: Redaction[];
  /** Detection sensitivity 0–100; regenerates `origin: "auto"` segments. */
  zoomSensitivity: number;
  /**
   * The whole recording is silent — the export drops the audio track rather than
   * writing a silent one. Separate from `mutedRanges` on purpose: see audio-edits.ts.
   */
  audioMuted: boolean;
  /** Source-anchored silenced spans; may overlap, and are never merged on input. */
  mutedRanges: MutedRange[];
  /**
   * The webcam layer (features/webcam): a global layout plus source-anchored hide/override
   * segments. `null` = this recording has no webcam track; the sidecar decides, never the
   * session (see `reconcileWebcam`).
   */
  webcam: WebcamScene | null;
  /**
   * The picture's background, padding, corner radius and shadow (features/video-editor-background):
   * drawn around the composed picture as the outermost step of the preview, the MP4 and the GIF.
   * Absent (a scene or a session from before backgrounds) = `DEFAULT_BACKGROUND`, today's picture.
   */
  background?: VideoBackground;
  /**
   * Floating images above the Clips sequence (features/video-editor-timeline). Absent = none, which
   * is every scene
   * saved before this field: it opens unchanged.
   */
  media?: ImageMediaItem[];
  /**
   * Recordings joined after the opened one (features/video-editor-timeline), each on its own fixed
   * range of the
   * source axis (`source-axis.ts`). Absent = only the opened recording, which is every scene
   * saved before this field: it opens unchanged.
   */
  sources?: SceneSource[];
  motionBlur?: boolean;
}

export function newId(): string {
  return crypto.randomUUID();
}

/**
 * The scene for a recording opened without a saved session: no zooms yet. The detector's
 * proposal is folded in afterwards by `withInitialZooms` (initial-zooms.ts), still as
 * part of the INITIAL scene and never as a commit, so opening and leaving the editor does
 * not count as an unsaved edit.
 *
 * `ZOOM_DEFAULTS` comes from zoom-model.ts rather than from the detector: scene.ts is
 * reachable from the export worker, and a VALUE import of detect-zoom-segments.ts would
 * pull the whole detector into that bundle.
 */
export function initialScene(
  durationSeconds: number,
  webcam: WebcamTrackMeta | null = null,
): VideoScene {
  return {
    items: [{ id: newId(), kind: "clip", sourceStart: 0, sourceEnd: durationSeconds }],
    cursor: { ...DEFAULT_CURSOR },
    overlays: [],
    zoomSegments: [],
    redactions: [],
    zoomSensitivity: ZOOM_DEFAULTS.sensitivity,
    audioMuted: false,
    mutedRanges: [],
    webcam: seedWebcamScene(webcam, durationSeconds),
    background: { ...DEFAULT_BACKGROUND },
    motionBlur: true,
  };
}

/** The scene's background, or the default for a scene that never set one. */
export function backgroundOf(scene: Pick<VideoScene, "background">): VideoBackground {
  return scene.background ?? DEFAULT_BACKGROUND;
}

/**
 * A saved scene against the recording it belongs to: the sidecar has the last word on whether
 * a webcam exists. Without a track the saved layer is dropped (its file is gone or never
 * was); with one and no saved layer (a session from before the webcam) the layer is seeded
 * from the recording, like a fresh scene. A saved layer on a recording that still has its
 * track is the user's edit and stays. Returns the same scene when nothing changes.
 * `durationSeconds` (the recording's) keeps a seeded gap inside it, as `initialScene` does.
 * `joinedHasWebcam`: a joined recording (features/video-editor-timeline) has a track, so the layer
 * stays even though
 * the opened recording has none; it is dropped only when neither has one.
 */
export function reconcileWebcam(
  scene: VideoScene,
  webcam: WebcamTrackMeta | null,
  durationSeconds: number,
  joinedHasWebcam = false,
): VideoScene {
  if (!webcam) return scene.webcam === null || joinedHasWebcam ? scene : { ...scene, webcam: null };
  return scene.webcam ? scene : { ...scene, webcam: seedWebcamScene(webcam, durationSeconds) };
}

/**
 * The webcam layer after joining a recording (features/video-editor-timeline). The layout stays one
 * per scene: a
 * scene that already has a layer keeps its shape and position, and only gains this recording's
 * hidden gaps, shifted into its range. A scene without a layer takes the joined recording's own
 * layout. Without a track on the joined recording the scene is unchanged.
 */
export function withJoinedWebcam(
  scene: VideoScene,
  meta: WebcamTrackMeta | null,
  source: SceneSource,
): VideoScene {
  if (!meta) return scene;
  const seeded = seedWebcamScene(meta, source.durationSeconds);
  if (!seeded) return scene;
  // Ids come from where a segment starts (`gap-<ms>`), so a shifted one is renamed to stay
  // unique against the same gap of another recording.
  const shifted = seeded.segments.map((segment) => {
    const start = segment.start + source.offset;
    return {
      ...segment,
      id: `gap-${Math.round(start * 1000)}`,
      start,
      end: segment.end + source.offset,
    };
  });
  const webcam = scene.webcam
    ? {
        layout: scene.webcam.layout,
        segments: [...scene.webcam.segments, ...shifted].sort((a, b) => a.start - b.start),
      }
    : { layout: seeded.layout, segments: shifted };
  return { ...scene, webcam };
}
