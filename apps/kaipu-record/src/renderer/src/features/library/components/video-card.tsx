import {
  CloudDownload,
  CloudUpload,
  Film,
  PenLine,
  Star,
  Tag,
  Trash2,
  Play,
  Upload,
} from "lucide-react";
import { useTranslations } from "@kaipu/i18n";
import { formatDuration, formatSize } from "@renderer/features/library/format";
import type { TagSummary } from "@shared/types";
import type { CloudItemAction, LibraryVideo } from "@renderer/features/library/types";
import { TagChip } from "../tags/tag-chip";
import { type EditBadge as EditBadgeState, isMaster } from "@renderer/features/library/lineage";
import { StorageMeta } from "./storage-meta";
import { KindBadge } from "./kind-badge";
import { MasterTag } from "./master-tag";
import { RecordingCaptureTag } from "./recording-capture-tag";
import { EditBadge } from "./edit-badge";
import { isReadOnlyItem } from "@renderer/features/library/read-only-item";
import { EvictedDownload } from "./evicted-download";
import { cx } from "@renderer/ui/cx";
import type { DestinationId } from "@renderer/features/prepare/destinations";
import { DestinationTag } from "@renderer/features/prepare/components/destination-tag";
import { SelectCheck, type ItemSelection } from "./select-check";
import styles from "./video-card.module.css";
import { uiArea, type UiAreaProps } from "@renderer/lib/ui-area";
import { LibraryTranscribeButton } from "@renderer/features/transcription/library-transcribe-button";

const CARD_TAGS_SHOWN = 3;

interface VideoCardProps {
  video: LibraryVideo;
  badge?: EditBadgeState;
  onNavigate(): void;
  onDelete(): void;
  /** Opens the item in the Editor workspace; omitted when it cannot be edited. */
  onEdit?(): void;
  /** Opens Export — "Export a copy" — for this recording (NIW2-578); omitted when there is nothing to prepare. */
  onPrepare?(): void;
  /** Opens the tag side panel for this item; omitted when it cannot be tagged. */
  onTags?(): void;
  /** This item is the one in the tag side panel. */
  selected?: boolean;
  /** A copy that finished in the background and has not been opened yet (NIW2-586). */
  justReady?: boolean;
  /** The item's tags, resolved from the registry (name + color). */
  tags?: readonly TagSummary[];
  /** A copy made for a destination: its poster says where it is going ("For YouTube"). */
  destination?: DestinationId | null;
  cloudAction?: CloudItemAction;
  /** The "⋯" menu (Move to ▸), shown with the other actions. */
  moveMenu?: React.ReactNode;
  /** Select mode: a click toggles the checkbox instead of opening the item. */
  selection?: ItemSelection;
  /** The catalog area this card is (`uiArea("…")`), put on its root. */
  ui?: UiAreaProps;
}

export function VideoCard({
  video,
  badge = null,
  onNavigate,
  onDelete,
  onEdit,
  onPrepare,
  onTags,
  selected = false,
  justReady = false,
  tags = [],
  destination = null,
  cloudAction,
  moveMenu,
  selection,
  ui,
}: VideoCardProps): React.JSX.Element {
  const t = useTranslations("library");
  // A few tags always visible under the title, the rest as "+N".
  const cardTags = tags.slice(0, CARD_TAGS_SHOWN);
  const hiddenTags = tags.length - cardTags.length;
  // NIW2-579: an imported video says so in the metadata line, not as a capture pill.
  const imported = video.capture?.mode === "import";

  const activate = (range: boolean): void => {
    if (video.stillCopying) return;
    if (!selection) return onNavigate();
    if (selection.disabledReason === null) selection.onToggle(range);
  };

  return (
    <div
      {...ui}
      className={styles.card}
      data-selected={selected || selection?.checked}
      aria-pressed={selection ? selection.checked : undefined}
      aria-disabled={selection?.disabledReason || video.stillCopying ? true : undefined}
      data-just-ready={justReady}
      onClick={(e) => activate(e.shiftKey)}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        // A key pressed on a control inside (the "⋯" menu, portaled or not, bubbles through
        // React) belongs to that control, not to the card.
        if (e.target !== e.currentTarget) return;
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          activate(e.shiftKey);
        }
      }}
    >
      <div
        className={styles.poster}
        data-webcam-thumbnail={
          video.kind === "recording" && video.webcam
            ? video.thumbnailNeedsWebcam
              ? "pending"
              : "done"
            : undefined
        }
      >
        {selection && (
          <span className={styles.selectCheck}>
            <SelectCheck selection={selection} />
          </span>
        )}
        {video.thumbnailUrl ? (
          <img src={video.thumbnailUrl} alt="" className={styles.posterImage} />
        ) : video.evicted === "media" ? (
          // Synced folders (decision 15): the provider offloaded the file. Nothing is fetched to
          // draw it; reading it would download it.
          <div className={styles.posterFallback} title={t("evictedHint")}>
            <CloudDownload size={22} strokeWidth={1.5} aria-hidden />
            <span className={styles.evictedLabel}>{t("evictedLabel")}</span>
            {video.id !== null && <EvictedDownload id={video.id} />}
          </div>
        ) : (
          <div className={styles.posterFallback} aria-hidden>
            <Film size={26} strokeWidth={1.5} />
          </div>
        )}

        <div className={styles.scrim} aria-hidden />

        {/* An original reads as the master (NIW2-585). The master tag takes its own line and
            the kind badge (screenshots) and capture tag sit below it, so a narrow card never
            clips them. A copy for a destination says where it is going instead. */}
        {isMaster(video) ? (
          <span className={styles.kindBadge} data-stacked="true">
            <MasterTag size="sm" overMedia screenshot={video.kind === "screenshot"} />
            <span className={styles.tagRow}>
              {video.kind === "screenshot" && <KindBadge kind={video.kind} />}
              {!imported && <RecordingCaptureTag capture={video.capture} />}
            </span>
          </span>
        ) : (
          <span className={styles.kindBadge}>
            {destination ? (
              <DestinationTag destination={destination} />
            ) : (
              <KindBadge kind={video.kind} />
            )}
            {!imported && <RecordingCaptureTag capture={video.capture} />}
          </span>
        )}

        {video.favorite === true && (
          <span
            className={styles.favoriteBadge}
            title={t("favoriteBadge")}
            aria-label={t("favoriteBadge")}
            data-favorite="true"
          >
            <Star size={13} strokeWidth={1.8} fill="currentColor" aria-hidden />
          </span>
        )}

        {video.durationSeconds > 0 && (
          <span className={styles.duration}>{formatDuration(video.durationSeconds)}</span>
        )}

        {video.kind !== "screenshot" && (
          <div className={styles.playLayer} aria-hidden>
            <span className={styles.playButton}>
              <Play size={18} fill="#fff" strokeWidth={0} />
            </span>
          </div>
        )}
      </div>

      <div className={styles.footer}>
        <p className={styles.title}>{video.title || t("untitled")}</p>
        <div className={styles.metaLine}>
          <StorageMeta video={video} />
          <EditBadge state={badge} />
          <div className={styles.end}>
            {/* Outside the hover-only actions: a running job and a "Transcribed" badge stay
                visible; the idle button appears with the other actions. */}
            <div className={styles.transcribeSlot}>
              <LibraryTranscribeButton
                video={video}
                variant="card"
                ui={uiArea("library.videoCardTranscribe")}
              />
            </div>
            <div className={styles.actions} onClick={(e) => e.stopPropagation()}>
              {onTags && (
                <button className={styles.action} onClick={onTags} title={t("tagsEdit")}>
                  <Tag size={14} strokeWidth={1.8} />
                </button>
              )}
              {onEdit && (
                <button className={styles.action} onClick={onEdit} title={t("edit")}>
                  <PenLine size={14} strokeWidth={1.8} />
                </button>
              )}
              {onPrepare && (
                <button
                  className={styles.action}
                  onClick={onPrepare}
                  title={t("exportCopy")}
                  aria-label={t("exportCopy")}
                >
                  <Upload size={14} strokeWidth={1.8} />
                </button>
              )}
              {cloudAction && (
                <button
                  className={styles.action}
                  onClick={cloudAction.onClick}
                  title={cloudAction.title ?? cloudAction.label}
                  aria-label={cloudAction.label}
                  disabled={cloudAction.disabled}
                >
                  {cloudAction.kind === "upload" ? (
                    <CloudUpload size={14} strokeWidth={1.8} />
                  ) : (
                    <CloudDownload size={14} strokeWidth={1.8} />
                  )}
                </button>
              )}
              {moveMenu}
              {video.id !== null && !isReadOnlyItem(video) && (
                <button
                  className={cx(styles.action, styles.delete)}
                  onClick={onDelete}
                  title={t("delete")}
                >
                  <Trash2 size={14} strokeWidth={1.8} />
                </button>
              )}
            </div>
          </div>
        </div>
        <span className={styles.specs}>
          {formatSize(video.fileSizeBytes)}
          {video.kind !== "screenshot" && ` · ${formatDuration(video.durationSeconds)}`}
          {imported && ` · ${t("importedMeta")}`}
        </span>
        {cardTags.length > 0 && (
          <ul className={styles.tags} aria-label={t("tagsLabel")}>
            {cardTags.map((tag) => (
              <li key={tag.id}>
                <TagChip name={tag.name} color={tag.color} />
              </li>
            ))}
            {hiddenTags > 0 && <li className={styles.tagMore}>+{hiddenTags}</li>}
          </ul>
        )}
      </div>
    </div>
  );
}
