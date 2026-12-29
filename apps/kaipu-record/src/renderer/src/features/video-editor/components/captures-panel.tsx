import { X } from "lucide-react";
import { useState } from "react";
import { useTranslations } from "@kaipu/i18n";
import { reportError, useFlag } from "@renderer/features/analytics";
import { TrashConfirmDialog } from "@renderer/features/library/components/trash-confirm-dialog";
import { notifyVaultRefusal } from "@renderer/features/library/vault-errors";
import type { LibraryVideo } from "@renderer/features/library/types";
import { uiArea } from "@renderer/lib/ui-area";
import { formatClock } from "../capture-time";
import { CaptureItem } from "./capture-item";
import styles from "./captures-panel.module.css";

export interface CapturesPanelProps {
  /** This video's captures, newest first. */
  captures: LibraryVideo[];
  /** False until the first read lands: nothing is said about "no captures" before that. */
  loaded: boolean;
  /** Seek the playhead to a capture's source time. */
  /**
   * `sceneSourceId`: the copy of the recording the capture came from (null/absent = opened).
   * `assetId`: the recording the capture links to; the list holds every recording the scene joins.
   */
  onSeek(sourceSeconds: number, sceneSourceId?: string | null, assetId?: string | null): void;
  /**
   * Open Add from Library on its Screenshots tab with this capture selected. The modal's one
   * chooser decides where it goes, so this adds nothing itself (NIW2-829).
   */
  onAddFromLibrary(capture: LibraryVideo): void;
  /** Move one capture to Kaipu's Trash (called only after the user confirms). */
  onTrash(capture: LibraryVideo): Promise<void>;
  /** Delete one capture permanently, after the dialog's second confirmation. */
  onDeleteNow(capture: LibraryVideo): Promise<void>;
  /** The capture that already exists at the playhead: outlined and scrolled into view. */
  highlightedId?: string | null;
  onClose(): void;
}

/**
 * The editor's right column while Captures is open (NIW2-764): it takes the inspector's
 * place, the way the cursor settings do. Lists this video's frame captures, newest first.
 * Capture frame itself is in the top bar. Hovering a capture's image shows a Go to button
 * that moves the playhead to that moment; with the `timeline-levels` flag on, each row opens
 * Add from Library with its image selected.
 */
export function CapturesPanel({
  captures,
  loaded,
  onSeek,
  onAddFromLibrary,
  onTrash,
  onDeleteNow,
  highlightedId = null,
  onClose,
}: CapturesPanelProps): React.JSX.Element {
  const t = useTranslations("videoEditor");
  // The button opens Add from Library, which exists only with the flag on (NIW2-772).
  const timelineLevels = useFlag("timeline-levels");
  const tLibrary = useTranslations("library");
  const [pendingDelete, setPendingDelete] = useState<LibraryVideo | null>(null);

  const runDelete = async (action: (target: LibraryVideo) => Promise<void>): Promise<void> => {
    if (!pendingDelete) return;
    const target = pendingDelete;
    try {
      await action(target);
    } catch (error) {
      // Files being fixed, or a read-only record: a plain notice, as the Library's delete gives.
      if (notifyVaultRefusal(error, tLibrary)) return;
      reportError(tLibrary("errorDelete"), error, {
        context: { id: target.id, phase: "delete-capture" },
      });
    } finally {
      setPendingDelete(null);
    }
  };
  const empty = loaded && captures.length === 0;
  return (
    <aside
      {...uiArea("editorVideo.capturesPanel")}
      className={styles.panel}
      aria-label={t("capturesTitle")}
      data-testid="captures-panel"
    >
      <div className={styles.header}>
        <h2 className={styles.title}>{t("capturesTitle")}</h2>
        <button
          type="button"
          className={styles.close}
          aria-label={t("capturesClose")}
          title={t("capturesClose")}
          onClick={onClose}
        >
          <X size={14} />
        </button>
      </div>
      {empty ? (
        <div className={styles.empty}>
          <p className={styles.emptyText}>{t("capturesEmpty")}</p>
        </div>
      ) : (
        <ul className={styles.list}>
          {captures.map((capture) => (
            <CaptureItem
              key={capture.assetId}
              capture={capture}
              imageLabel={capture.title}
              highlighted={capture.assetId === highlightedId}
              // A slide frame has no second in the video: no Go to for it.
              onSeek={
                capture.sourceTimeSeconds === null
                  ? undefined
                  : () =>
                      onSeek(
                        capture.sourceTimeSeconds as number,
                        capture.sourceSceneSourceId,
                        capture.sourceVideoAssetId,
                      )
              }
              seekLabel={
                capture.sourceTimeSeconds === null
                  ? undefined
                  : t("captureSeek", { time: formatClock(capture.sourceTimeSeconds) })
              }
              onAddFromLibrary={timelineLevels ? () => onAddFromLibrary(capture) : undefined}
              addFromLibraryLabel={t("captureAddFromLibrary")}
              onDelete={() => setPendingDelete(capture)}
              deleteLabel={t("captureDelete")}
            />
          ))}
        </ul>
      )}
      {pendingDelete && (
        <TrashConfirmDialog
          title={pendingDelete.title}
          hasCloudCopy={pendingDelete.availability === "local-and-cloud"}
          onCancel={() => setPendingDelete(null)}
          onMoveToTrash={() => runDelete(onTrash)}
          onDeleteNow={() => runDelete(onDeleteNow)}
        />
      )}
    </aside>
  );
}
