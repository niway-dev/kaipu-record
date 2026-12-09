/**
 * Inspector for a selected zoom (UI spec § 7.1): origin badge, range, Level, Motion preset,
 * Mode, framing and Remove. Every control edits through ZoomEditing, which flips the segment to
 * `origin: "manual"`.
 *
 * "Lock here" commits the mode AND the anchor in one step: `anchorNow()` is where the
 * camera box sits at this instant, so locking freezes the picture the user is looking
 * at. Without the anchor, updateZoom would fall back to the frame centre and the camera
 * would jump (plans/video-editor-v2/09).
 */
import { Crosshair, Frame, Lock, Trash2 } from "lucide-react";
import { useTranslations } from "@kaipu/i18n";
import { uiArea } from "@renderer/lib/ui-area";
import { sourceRangeToTimelineBlocks } from "../../source-time";
import type { LayoutEntry } from "../../timeline";
import type { ZoomEditing } from "../../zoom/use-zoom-editing";
import {
  isSoftZoom,
  resolveMotionPreset,
  ZOOM_LIMITS,
  ZOOM_MOTION_PRESETS,
  type ZoomMotionPreset,
  type ZoomSegment,
} from "../../zoom/zoom-model";
import { HistorySlider } from "../history-slider";
import { formatPrecise } from "./format";
import styles from "./inspector.module.css";
import { ZoomMiniMap } from "./zoom-mini-map";

const LEVEL_CHIPS = [1.5, 1.8, 2.2] as const;

export function ZoomInspector({
  segment,
  index,
  layout,
  zooms,
  sourceHeight,
  anchorNow,
  framing,
  onFramingChange,
  onRemoved,
}: {
  segment: ZoomSegment;
  /** 1-based position among the visible zooms, for the "Zoom 2" header. */
  index: number;
  layout: LayoutEntry[];
  zooms: ZoomEditing;
  /** Decoded source video height in px (0 if not yet known) — feeds the soft-zoom hint
   *  (plans/video-editor-v2/12): recordings are capped at the quality preset's height, so
   *  a big enough scale upsamples visibly. */
  sourceHeight: number;
  /** Where the camera box is right now, normalized and clamped — the anchor Lock pins. */
  anchorNow(): { x: number; y: number };
  /** The full-frame camera box is out on the stage instead of the live zoomed picture. */
  framing: boolean;
  onFramingChange(framing: boolean): void;
  onRemoved(): void;
}): React.JSX.Element {
  const t = useTranslations("videoEditor");
  const blocks = sourceRangeToTimelineBlocks(layout, segment.start, segment.end);
  const from = blocks[0]?.timelineStart ?? 0;
  const to = blocks[blocks.length - 1]?.timelineEnd ?? 0;
  const badge =
    segment.trigger === "click"
      ? t("zoomBadgeClick")
      : segment.trigger === "dwell"
        ? t("zoomBadgeDwell")
        : t("zoomBadgeManual");

  const preset = resolveMotionPreset(segment);
  const presetLabel: Record<ZoomMotionPreset, string> = {
    quick: t("zoomPresetQuick"),
    smooth: t("zoomPresetSmooth"),
    cinematic: t("zoomPresetCinematic"),
  };

  return (
    <section
      {...uiArea("editorVideo.zoomInspector")}
      className={styles.panel}
      aria-label={t("zoomTitle", { n: index })}
    >
      <header className={styles.header}>
        <h2 className={styles.title}>{t("zoomTitle", { n: index })}</h2>
        <span className={styles.badge}>{badge}</span>
      </header>
      <p className={styles.range}>
        {formatPrecise(from)} → {formatPrecise(to)}
      </p>
      <HistorySlider
        label={t("zoomLevel")}
        value={segment.scale}
        min={ZOOM_LIMITS.minScale}
        max={ZOOM_LIMITS.maxScale}
        step={0.1}
        format={(v) => `${v.toFixed(1)}×`}
        onBegin={zooms.begin}
        onLive={(scale) => zooms.livePatch(segment.id, { scale })}
        onEnd={zooms.end}
        onCommit={(scale) => zooms.commitPatch(segment.id, { scale })}
      />
      {isSoftZoom(sourceHeight, segment.scale) && (
        <p className={styles.hint}>{t("zoomSoftHint")}</p>
      )}
      <div className={styles.chips}>
        {LEVEL_CHIPS.map((level) => (
          <button
            key={level}
            type="button"
            aria-pressed={segment.scale === level}
            className={segment.scale === level ? styles.segmentActive : styles.segment}
            onClick={() => zooms.commitPatch(segment.id, { scale: level })}
          >
            {level.toFixed(1)}×
          </button>
        ))}
      </div>
      <div className={styles.segmented3} role="group" aria-label={t("zoomMotion")}>
        {ZOOM_MOTION_PRESETS.map((key) => (
          <button
            key={key}
            type="button"
            aria-pressed={preset === key}
            className={preset === key ? styles.segmentActive : styles.segment}
            onClick={() => zooms.commitPatch(segment.id, { preset: key })}
          >
            {presetLabel[key]}
          </button>
        ))}
      </div>
      <div className={styles.segmented} role="group" aria-label={t("zoomMode")}>
        <button
          type="button"
          aria-pressed={segment.mode === "follow"}
          className={segment.mode === "follow" ? styles.segmentActive : styles.segment}
          onClick={() => zooms.commitPatch(segment.id, { mode: "follow", anchor: null })}
        >
          <Crosshair size={14} />
          {t("zoomFollow")}
        </button>
        <button
          type="button"
          aria-pressed={segment.mode === "fixed"}
          className={segment.mode === "fixed" ? styles.segmentActive : styles.segment}
          onClick={() => zooms.commitPatch(segment.id, { mode: "fixed", anchor: anchorNow() })}
        >
          <Lock size={14} />
          {t("zoomLock")}
        </button>
      </div>
      <p className={styles.note}>
        {segment.mode === "follow" ? t("zoomFollowNote") : t("zoomLockNote")}
      </p>
      <ZoomMiniMap
        scale={segment.scale}
        center={anchorNow()}
        onBegin={zooms.begin}
        onMove={(center) => zooms.liveLock(segment.id, center)}
        onEnd={zooms.end}
      />
      <button
        type="button"
        aria-pressed={framing}
        className={framing ? styles.segmentActive : styles.secondaryButton}
        onClick={() => onFramingChange(!framing)}
      >
        <Frame size={14} />
        {t("zoomAdjustFraming")}
      </button>
      <button
        type="button"
        className={styles.dangerButton}
        onClick={() => {
          zooms.remove(segment.id);
          onRemoved();
        }}
      >
        <Trash2 size={14} />
        {t("zoomRemove")}
      </button>
    </section>
  );
}
