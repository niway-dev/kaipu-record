import React from "react";
import { AlertTriangle, PauseCircle, RefreshCw } from "lucide-react";
import { useTranslations } from "@kaipu/i18n";
import type { CapacityView } from "@kaipu/domain/capacity";
import { barSegments, committedPercent, isAlmostFull, isOverQuota } from "@kaipu/domain/capacity";
import { formatBytesDecimal } from "@kaipu/domain/constants";
import type { StorageUsage } from "@shared/types/cloud-storage";
import { uiArea } from "@renderer/lib/ui-area";
import styles from "./quota-bar.module.css";

export const QUOTA_NOTICE_PERCENT = 75;

export interface QuotaLevel {
  level: "normal" | "notice" | "prominent";
  percent: number;
}

export function quotaLevel(usage: StorageUsage): QuotaLevel {
  const percent = committedPercent(usage);
  if (isAlmostFull(usage) || isOverQuota(usage)) return { level: "prominent", percent };
  if (percent >= QUOTA_NOTICE_PERCENT) return { level: "notice", percent };
  return { level: "normal", percent };
}

type QuotaState =
  | "loading"
  | "ok"
  | "warning75"
  | "warning90"
  | "stale"
  | "error"
  | "sessionExpired"
  | "notAvailable"
  | "uploadsPaused";

function stateOf(view: CapacityView): QuotaState {
  switch (view.kind) {
    case "loading":
      return "loading";
    case "error":
      return "error";
    case "session-expired":
      return "sessionExpired";
    case "not-available":
      return "notAvailable";
    case "usage": {
      if (view.suspended) return "uploadsPaused";
      if (view.staleSince !== null) return "stale";
      const { level } = quotaLevel(view.usage);
      return level === "prominent" ? "warning90" : level === "notice" ? "warning75" : "ok";
    }
    case "signed-out":
    case "beta-unavailable":
      return "ok";
  }
}

export interface QuotaBarProps {
  view: CapacityView;
  refreshing: boolean;
  onRefresh(): void;
  onSignIn(): void;
}

export function QuotaBar({
  view,
  refreshing,
  onRefresh,
  onSignIn,
}: QuotaBarProps): React.JSX.Element | null {
  const t = useTranslations("transfers");
  if (view.kind === "signed-out" || view.kind === "beta-unavailable") return null;
  const state = stateOf(view);
  const level =
    view.kind === "usage" ? quotaLevel(view.usage) : { level: "normal" as const, percent: 0 };

  return (
    <div
      {...uiArea("library.quota")}
      className={styles.quota}
      data-state={state}
      data-level={level.level}
      role="group"
      aria-label={t("quotaTitle")}
    >
      {view.kind === "loading" && (
        <div className={styles.loading} aria-busy="true">
          <span className={styles.barTrack} data-loading aria-hidden />
          <span className={styles.muted}>{t("quotaLoading")}</span>
        </div>
      )}

      {view.kind === "usage" && (
        <UsageQuota
          view={view}
          percent={level.percent}
          onRefresh={onRefresh}
          refreshing={refreshing}
        />
      )}

      {view.kind === "error" && (
        <div className={styles.inlineNotice} role="status">
          <AlertTriangle size={13} aria-hidden />
          <span>{t("quotaError")}</span>
          <button
            type="button"
            className={styles.iconButton}
            onClick={onRefresh}
            disabled={refreshing}
            title={t("quotaRetry")}
            aria-label={t("quotaRetry")}
          >
            <RefreshCw size={12} aria-hidden />
          </button>
        </div>
      )}

      {view.kind === "session-expired" && (
        <div className={styles.inlineNotice} role="status">
          <span>{t("quotaSessionExpired")}</span>
          <button type="button" className={styles.textButton} onClick={onSignIn}>
            {t("quotaSignIn")}
          </button>
        </div>
      )}

      {view.kind === "not-available" && (
        <div className={styles.inlineNotice} role="status">
          <span>{t("quotaNotAvailable")}</span>
        </div>
      )}
    </div>
  );
}

function UsageQuota({
  view,
  percent,
  onRefresh,
  refreshing,
}: {
  view: Extract<CapacityView, { kind: "usage" }>;
  percent: number;
  onRefresh(): void;
  refreshing: boolean;
}): React.JSX.Element {
  const t = useTranslations("transfers");
  const { usage } = view;
  const segments = barSegments(usage);
  const used = formatBytesDecimal(usage.usedBytes);
  const reserved = formatBytesDecimal(usage.reservedBytes);
  // `null` is a server with no cap: the space used, with no bar, percentage or full state.
  const capacity = usage.capacityBytes === null ? null : formatBytesDecimal(usage.capacityBytes);
  const level = quotaLevel(usage).level;
  return (
    <>
      <div className={styles.barRow}>
        {capacity !== null && (
          <div
            className={styles.barTrack}
            role="img"
            aria-label={t("quotaBarLabel", { used, reserved, capacity })}
          >
            <span className={styles.barUsed} style={{ width: `${segments.used}%` }} />
            <span className={styles.barReserved} style={{ width: `${segments.reserved}%` }} />
          </div>
        )}
        <span className={styles.summary}>
          {capacity !== null ? t("quotaLabel", { used, capacity }) : t("quotaUsed", { used })}
        </span>
        {(view.staleSince !== null || view.suspended) && (
          <button
            type="button"
            className={styles.iconButton}
            onClick={onRefresh}
            disabled={refreshing}
            title={t("quotaRefresh")}
            aria-label={t("quotaRefresh")}
          >
            <RefreshCw size={12} aria-hidden />
          </button>
        )}
      </div>
      {view.staleSince !== null && (
        <span className={styles.stale} role="status">
          {t("quotaStale")}
        </span>
      )}
      {view.suspended && (
        <span className={styles.paused} role="status">
          <PauseCircle size={12} aria-hidden />
          {t("quotaUploadsPaused")}
        </span>
      )}
      {!view.suspended && level === "notice" && (
        <span className={styles.notice} role="status">
          {t("quotaWarning75", { percent: Math.round(percent) })}
        </span>
      )}
      {!view.suspended && level === "prominent" && (
        <span className={styles.prominent} role="status">
          <AlertTriangle size={13} aria-hidden />
          {t("quotaWarning90")}
        </span>
      )}
    </>
  );
}
