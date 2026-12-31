import { useEffect, useState } from "react";
import { useTranslations } from "@kaipu/i18n";
import type { EvictedDownloadStatus } from "@shared/types/library-storage";
import { useSyncedLibrary } from "@renderer/features/workspaces/synced-library";
import { uiArea } from "@renderer/lib/ui-area";
import { subscribeEvictedDownload } from "./evicted-download-events";
import styles from "./evicted-download.module.css";

/**
 * "Download" for an item a sync provider offloaded (AC3): main reads the file in a child process
 * and pushes the percentage; a stall or a failure offers Retry. Shown only in a shared library.
 * The click never reaches the card or row under it.
 */
export function EvictedDownload({ id }: { id: string }): React.JSX.Element | null {
  const t = useTranslations("library");
  const shared = useSyncedLibrary();
  const [status, setStatus] = useState<EvictedDownloadStatus>({ state: "idle" });

  useEffect(() => {
    let live = true;
    let receivedEvent = false;
    const unsubscribe = subscribeEvictedDownload(id, (next) => {
      receivedEvent = true;
      setStatus(next);
    });
    // A read that began before this mounted sends nothing until its next tick: ask main where it
    // stands. Any pushed event (including `idle` from a cancel) that arrives first is newer.
    void window.electronAPI
      .evictedDownloadStatus(id)
      .then((current) => {
        if (live && !receivedEvent) setStatus((prev) => (prev.state === "idle" ? current : prev));
      })
      .catch(() => {});
    return () => {
      live = false;
      unsubscribe();
    };
  }, [id]);

  if (!shared || status.state === "done") return null;

  const begin = (): void => {
    setStatus({ state: "downloading", percent: 0 });
    window.electronAPI.startEvictedDownload(id).catch(() => setStatus({ state: "failed" }));
  };
  const act = (run: () => void) => (e: React.SyntheticEvent) => {
    e.stopPropagation();
    run();
  };
  const button = (label: string, run: () => void): React.JSX.Element => (
    <button type="button" className={styles.button} onClick={act(run)}>
      {label}
    </button>
  );

  return (
    <div
      {...uiArea("library.evictedDownload")}
      className={styles.root}
      data-state={status.state === "idle" ? "ready" : status.state}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
    >
      {status.state === "downloading" && (
        <>
          <span className={styles.text} role="status">
            {t("downloadProgress", { percent: status.percent })}
          </span>
          {button(t("downloadCancel"), () => void window.electronAPI.cancelEvictedDownload(id))}
        </>
      )}
      {status.state === "stalled" && (
        <>
          <span className={styles.text} role="status">
            {t("downloadStalled")}
          </span>
          {button(t("downloadRetry"), begin)}
        </>
      )}
      {status.state === "failed" && (
        <>
          <span className={styles.text} role="status">
            {t("downloadFailed")}
          </span>
          {button(t("downloadRetry"), begin)}
        </>
      )}
      {status.state === "idle" && button(t("download"), begin)}
    </div>
  );
}
