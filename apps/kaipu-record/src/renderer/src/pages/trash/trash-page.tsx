import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Film,
  Image as ImageIcon,
  RefreshCw,
  RotateCcw,
  Trash2,
} from "lucide-react";
import { useLocale, useTranslations } from "@kaipu/i18n";
import {
  Button,
  ModalActions,
  ModalButton,
  ModalIcon,
  ModalName,
  ModalOverlay,
  ModalText,
  ModalTitle,
} from "@kaipu/ui";
import type { TrashEntry } from "@shared/types/library-trash";
import { calendarDate, formatSize } from "@renderer/features/library/format";
import { useTrashActions } from "@renderer/features/library/use-trash-actions";
import { mediaUrl } from "@renderer/lib/media-url";
import { uiArea } from "@renderer/lib/ui-area";
import styles from "./trash-page.module.css";

const DAY_MS = 24 * 60 * 60 * 1000;

function TrashCard({
  entry,
  busy,
  onRestore,
  onDeleteNow,
}: {
  entry: TrashEntry;
  busy: boolean;
  onRestore: () => void;
  onDeleteNow: () => void;
}): React.JSX.Element {
  const t = useTranslations("trash");
  const locale = useLocale();
  const [imageFailed, setImageFailed] = useState(false);
  const days = Math.max(0, Math.ceil((entry.expiresAt - Date.now()) / DAY_MS));
  const kind =
    entry.mediaKind === "recording"
      ? t("kindRecording")
      : entry.mediaKind === "screenshot"
        ? t("kindScreenshot")
        : t("kindGif");
  return (
    <li className={styles.card}>
      <div className={styles.poster}>
        {!imageFailed && (
          <img
            className={styles.posterImage}
            src={mediaUrl("trash-thumb", entry.entryId)}
            alt=""
            onError={() => setImageFailed(true)}
          />
        )}
        {imageFailed && (
          <div className={styles.posterFallback} aria-hidden>
            {entry.mediaKind === "recording" ? (
              <Film size={30} strokeWidth={1.5} />
            ) : (
              <ImageIcon size={30} strokeWidth={1.5} />
            )}
          </div>
        )}
      </div>
      <div className={styles.body}>
        <p className={styles.name} title={entry.title}>
          {entry.title}
        </p>
        <p className={styles.meta}>
          {kind} · {formatSize(entry.bytes)}
        </p>
        <p className={styles.expires} data-urgent={days <= 3 || undefined}>
          {days === 0 ? t("expiresToday") : t("expiresIn", { count: days })}
        </p>
        {entry.hasCloudCopy && (
          <p className={styles.cloud}>
            {t("cloudCopyDeletedOn", { date: calendarDate(entry.expiresAt, locale) })}
          </p>
        )}
        {entry.cloudElsewhere && <p className={styles.cloud}>{t("uploadedElsewhere")}</p>}
        <div className={styles.actions}>
          <button type="button" className={styles.restore} onClick={onRestore} disabled={busy}>
            <RotateCcw size={14} strokeWidth={1.8} aria-hidden />
            {t("restore")}
          </button>
          <button type="button" className={styles.deleteNow} onClick={onDeleteNow} disabled={busy}>
            <Trash2 size={14} strokeWidth={1.8} aria-hidden />
            {t("deleteNow")}
          </button>
        </div>
      </div>
    </li>
  );
}

/** Kaipu's Trash screen (features/library-trash). */
export function TrashPage(): React.JSX.Element {
  const t = useTranslations("trash");
  const tCommon = useTranslations("common");
  const { restoreEntries, deleteEntry, emptyTrash } = useTrashActions();
  const [entries, setEntries] = useState<TrashEntry[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<TrashEntry | null>(null);
  const [pendingEmpty, setPendingEmpty] = useState(false);
  const seq = useRef(0);

  const load = useCallback(async (): Promise<void> => {
    const mine = ++seq.current;
    try {
      const list = await window.electronAPI.listTrash();
      if (mine !== seq.current) return;
      setEntries(list);
      setFailed(false);
    } catch {
      if (mine !== seq.current) return;
      setFailed(true);
    }
  }, []);

  useEffect(() => {
    void load();
    const offLibrary = window.electronAPI.onLibraryChanged(() => void load());
    let lastWorkspace = window.electronAPI.workspaces?.activeId?.() ?? null;
    const offWorkspace = window.electronAPI.workspaces?.onChanged?.((state) => {
      const switched = lastWorkspace !== null && state.activeId !== lastWorkspace;
      lastWorkspace = state.activeId;
      if (switched) {
        seq.current += 1;
        setEntries(null);
        setFailed(false);
        setPendingDelete(null);
        setPendingEmpty(false);
      }
      void load();
    });
    return () => {
      seq.current += 1;
      offLibrary();
      offWorkspace?.();
    };
  }, [load]);

  const retry = (): void => {
    setEntries(null);
    setFailed(false);
    void load();
  };

  const totalBytes = useMemo(
    () => (entries ?? []).reduce((total, entry) => total + entry.bytes, 0),
    [entries],
  );

  const restore = async (entry: TrashEntry): Promise<void> => {
    if (busy) return;
    setBusy(true);
    try {
      await restoreEntries([entry]);
      await load();
    } finally {
      setBusy(false);
    }
  };

  const confirmDelete = async (): Promise<void> => {
    const entry = pendingDelete;
    if (!entry || busy) return;
    setBusy(true);
    try {
      await deleteEntry(entry);
      setPendingDelete(null);
      await load();
    } finally {
      setBusy(false);
    }
  };

  const confirmEmpty = async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    try {
      await emptyTrash();
      setPendingEmpty(false);
      await load();
    } finally {
      setBusy(false);
    }
  };

  const hasItems = !failed && entries !== null && entries.length > 0;
  return (
    <div {...uiArea("trash.page")} className={styles.page}>
      <header {...uiArea("trash.header")} className={styles.header}>
        <div className={styles.headerText}>
          <h1 className={styles.title}>{t("title")}</h1>
          {hasItems && (
            <p className={styles.summary}>
              {t("summary", { count: entries.length })} ·{" "}
              {t("willFree", { size: formatSize(totalBytes) })}
            </p>
          )}
        </div>
        {hasItems && (
          <button
            type="button"
            className={styles.emptyButton}
            onClick={() => setPendingEmpty(true)}
            disabled={busy}
          >
            <Trash2 size={15} strokeWidth={1.8} aria-hidden />
            {t("emptyTrash")}
          </button>
        )}
      </header>

      {failed ? (
        <div {...uiArea("trash.emptyState")} className={styles.state}>
          <AlertTriangle size={44} className={styles.stateIcon} aria-hidden />
          <h2 className={styles.stateTitle}>{t("errorTitle")}</h2>
          <p className={styles.stateBody}>{t("errorBody")}</p>
          <Button variant="primary" onClick={retry}>
            <RefreshCw size={15} strokeWidth={1.8} aria-hidden />
            {t("retry")}
          </Button>
        </div>
      ) : entries === null ? (
        <div {...uiArea("trash.emptyState")} className={styles.state}>
          <Trash2 size={44} className={styles.stateIcon} aria-hidden />
          <p className={styles.stateBody} role="status">
            {t("loading")}
          </p>
        </div>
      ) : entries.length === 0 ? (
        <div {...uiArea("trash.emptyState")} className={styles.state}>
          <Trash2 size={44} className={styles.stateIcon} aria-hidden />
          <h2 className={styles.stateTitle}>{t("emptyTitle")}</h2>
          <p className={styles.stateBody}>{t("emptyBody")}</p>
        </div>
      ) : (
        <ul {...uiArea("trash.grid")} className={styles.grid}>
          {entries.map((entry) => (
            <TrashCard
              key={entry.entryId}
              entry={entry}
              busy={busy}
              onRestore={() => void restore(entry)}
              onDeleteNow={() => setPendingDelete(entry)}
            />
          ))}
        </ul>
      )}

      {pendingDelete && (
        <ModalOverlay
          onCancel={() => {
            if (!busy) setPendingDelete(null);
          }}
          labelledBy="trash-delete-now-title"
        >
          <div {...uiArea("trash.confirmDialog")}>
            <ModalIcon tone="danger">
              <Trash2 size={20} strokeWidth={1.8} />
            </ModalIcon>
            <ModalTitle id="trash-delete-now-title">{t("deleteNowTitle")}</ModalTitle>
            <ModalText>
              <ModalName>{pendingDelete.title}</ModalName> {t("confirmDeleteBody")}
            </ModalText>
            <ModalActions>
              <ModalButton variant="ghost" onClick={() => setPendingDelete(null)} disabled={busy}>
                {tCommon("cancel")}
              </ModalButton>
              <ModalButton variant="danger" onClick={() => void confirmDelete()} disabled={busy}>
                {busy ? t("deleting") : t("deleteNow")}
              </ModalButton>
            </ModalActions>
          </div>
        </ModalOverlay>
      )}

      {pendingEmpty && (
        <ModalOverlay
          onCancel={() => {
            if (!busy) setPendingEmpty(false);
          }}
          labelledBy="trash-empty-title"
        >
          <div {...uiArea("trash.confirmDialog")}>
            <ModalIcon tone="danger">
              <Trash2 size={20} strokeWidth={1.8} />
            </ModalIcon>
            <ModalTitle id="trash-empty-title">{t("confirmEmptyTitle")}</ModalTitle>
            <ModalText>{t("confirmEmptyBody", { count: entries?.length ?? 0 })}</ModalText>
            <ModalActions>
              <ModalButton variant="ghost" onClick={() => setPendingEmpty(false)} disabled={busy}>
                {tCommon("cancel")}
              </ModalButton>
              <ModalButton variant="danger" onClick={() => void confirmEmpty()} disabled={busy}>
                {busy ? t("deleting") : t("emptyTrash")}
              </ModalButton>
            </ModalActions>
          </div>
        </ModalOverlay>
      )}
    </div>
  );
}
