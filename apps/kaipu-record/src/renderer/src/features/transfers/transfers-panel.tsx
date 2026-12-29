import React, { useEffect } from "react";
import { CloudDownload, CloudUpload, X } from "lucide-react";
import { useTranslations } from "@kaipu/i18n";
import { formatBytesDecimal } from "@kaipu/domain/constants";
import type { TransferView } from "@shared/types/cloud-transfers";
import type { LibraryVideo } from "@renderer/features/library/types";
import { isTransferCancellable, isTransferRetryable } from "@shared/cloud-transfers-selectors";
import { uiArea } from "@renderer/lib/ui-area";
import { cx } from "@renderer/ui/cx";
import { progressPercent, transferFailedCopy, transferStateKey } from "./transfer-copy";
import styles from "./transfers-panel.module.css";

export interface TransfersPanelProps {
  transfers: readonly TransferView[];
  videos: readonly LibraryVideo[];
  onClose(): void;
  onCancel(transferId: string): void;
  onRetry(transferId: string): void;
  onRetryAll(): void;
  onClearFinished(): void;
  onSignIn(): void;
}

/**
 * Non-modal transfer list opened from the Library header. Each row carries its state copy,
 * indeterminate progress while preparing/verifying, determinate progress only when bytes are
 * known, and the controls the states table allows.
 */
export function TransfersPanel({
  transfers,
  videos,
  onClose,
  onCancel,
  onRetry,
  onRetryAll,
  onClearFinished,
  onSignIn,
}: TransfersPanelProps): React.JSX.Element {
  const t = useTranslations("transfers");
  const byAsset = new Map(videos.map((video) => [video.assetId, video]));
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const canRetryAll = transfers.some(
    (transfer) =>
      transfer.state === "failed" ||
      transfer.state === "interrupted" ||
      transfer.state === "paused-offline",
  );
  const canClearFinished = transfers.some((transfer) => transfer.state === "failed");

  return (
    <aside
      {...uiArea("library.transfersPanel")}
      className={styles.panel}
      role="dialog"
      aria-modal="false"
      aria-label={t("panelTitle")}
    >
      <header className={styles.header}>
        <h2 className={styles.title}>{t("panelTitle")}</h2>
        <button
          type="button"
          className={styles.iconButton}
          onClick={onClose}
          aria-label={t("close")}
          title={t("close")}
        >
          <X size={15} strokeWidth={1.8} />
        </button>
      </header>

      {transfers.length === 0 ? (
        <div className={styles.empty}>
          <p className={styles.emptyTitle}>{t("empty")}</p>
          <p className={styles.emptyDetail}>{t("emptyDetail")}</p>
        </div>
      ) : (
        <ul className={styles.list}>
          {transfers.map((transfer) => {
            const video = byAsset.get(transfer.assetId);
            const title = video?.title || t("unknownItem");
            const kind =
              video?.kind === "recording"
                ? t("kindRecording")
                : video?.kind === "screenshot"
                  ? t("kindScreenshot")
                  : video?.kind === "gif"
                    ? t("kindGif")
                    : transfer.direction === "upload"
                      ? t("directionUpload")
                      : t("directionDownload");
            const stateCopy =
              transfer.state === "failed"
                ? transferFailedCopy(t, transfer)
                : t(transferStateKey(transfer.state, transfer.direction));
            const percent = progressPercent(transfer.progress);
            const indeterminate =
              transfer.state === "preparing" ||
              transfer.state === "verifying" ||
              ((transfer.state === "uploading" || transfer.state === "downloading") &&
                percent === null);
            const showProgress =
              indeterminate ||
              ((transfer.state === "uploading" || transfer.state === "downloading") &&
                percent !== null);
            return (
              <li
                key={transfer.transferId}
                className={styles.item}
                data-state={transfer.state}
                data-direction={transfer.direction}
              >
                <div className={styles.itemHead}>
                  <span className={styles.directionIcon} aria-hidden>
                    {transfer.direction === "upload" ? (
                      <CloudUpload size={15} strokeWidth={1.8} />
                    ) : (
                      <CloudDownload size={15} strokeWidth={1.8} />
                    )}
                  </span>
                  <div className={styles.itemText}>
                    <span className={styles.itemTitle}>{title}</span>
                    <span className={styles.meta}>
                      {kind} ·{" "}
                      {transfer.direction === "upload"
                        ? t("directionUpload")
                        : t("directionDownload")}
                    </span>
                  </div>
                </div>
                <p
                  className={styles.stateCopy}
                  role={transfer.state === "failed" ? "alert" : "status"}
                >
                  {stateCopy}
                  {showProgress && percent !== null && ` ${percent}%`}
                </p>
                {showProgress && (
                  <div
                    className={styles.progressTrack}
                    role="progressbar"
                    aria-label={t("progressLabel", { title, state: stateCopy })}
                    aria-valuemin={indeterminate ? undefined : 0}
                    aria-valuemax={indeterminate ? undefined : 100}
                    aria-valuenow={indeterminate ? undefined : (percent ?? 0)}
                    data-indeterminate={indeterminate || undefined}
                  >
                    <span
                      className={styles.progressBar}
                      style={indeterminate ? undefined : { width: `${percent ?? 0}%` }}
                    />
                  </div>
                )}
                {percent !== null && transfer.progress && (
                  <span className={styles.bytes}>
                    {t("bytesOf", {
                      done: formatBytesDecimal(transfer.progress.sentBytes),
                      total: formatBytesDecimal(transfer.progress.totalBytes),
                    })}
                  </span>
                )}
                <div className={styles.controls}>
                  {transfer.state === "paused-auth" && (
                    <button
                      type="button"
                      className={cx(styles.button, styles.primary)}
                      onClick={onSignIn}
                    >
                      {t("signIn")}
                    </button>
                  )}
                  {isTransferRetryable(transfer.state) && (
                    <button
                      type="button"
                      className={styles.button}
                      onClick={() => onRetry(transfer.transferId)}
                    >
                      {t("retry")}
                    </button>
                  )}
                  {isTransferCancellable(transfer.state) && (
                    <button
                      type="button"
                      className={styles.button}
                      onClick={() => onCancel(transfer.transferId)}
                    >
                      {t("cancel")}
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {transfers.length > 0 && (
        <footer className={styles.footer}>
          <button
            type="button"
            className={styles.button}
            onClick={onRetryAll}
            disabled={!canRetryAll}
          >
            {t("retryPendingUploads")}
          </button>
          <button
            type="button"
            className={styles.button}
            onClick={onClearFinished}
            disabled={!canClearFinished}
          >
            {t("clearFinished")}
          </button>
        </footer>
      )}
    </aside>
  );
}
