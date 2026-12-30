import type { ReactNode } from "react";
import * as stylex from "@stylexjs/stylex";
import { Info, Lock, Pause, RefreshCw, TriangleAlert } from "lucide-react";
import { useLocale, useTranslations, type Translator } from "@kaipu/i18n";
import { barSegments, isAlmostFull, isOverQuota, type CapacityView } from "@kaipu/domain/capacity";
import { MAX_VIDEO_BYTES } from "@kaipu/domain/constants";

import { screen, tone } from "../app/app.stylex";
import { kl } from "../auth/auth.stylex";
import { Button, buttonProps } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";
import { Skeleton } from "@/components/ui/skeleton";
import { formatBytesForLocale } from "@/lib/format-bytes";

import { PlanLine, type Plan } from "./plan-line";
import { UsageBar } from "./usage-bar";

function ageLabel(t: Translator<"storageCloud">, since: number, now: number): string {
  const minutes = Math.floor((now - since) / 60_000);
  if (minutes < 1) return t("ageJustNow");
  if (minutes < 60) return t("ageMinutes", { count: minutes });
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return t("ageHours", { count: hours });
  return t("ageDays", { count: Math.floor(hours / 24) });
}

const SIGN_IN_AGAIN = "/auth/login?redirect=%2Faccount%2Fstorage";

export interface StorageViewProps {
  view: CapacityView;
  plan: Plan | null;
  refreshing: boolean;
  onRefresh(): void;
  now?: number;
  /** Where "sign in again" returns to; defaults to the storage page, where this view lives. */
  signInAgainHref?: string;
  /** The account page's compact loading skeleton (no stat row). */
  compact?: boolean;
}

/**
 * Every query state has its own rendering; none of them shows zeros for a failed query. Numbers
 * are the server's, formatted and never recomputed, except the bar widths.
 */
export function StorageView({
  view,
  plan,
  refreshing,
  onRefresh,
  now = Date.now(),
  signInAgainHref = SIGN_IN_AGAIN,
  compact = false,
}: StorageViewProps) {
  const t = useTranslations("account");
  const ts = useTranslations("storageCloud");
  const locale = useLocale();
  const bytes = (n: number): string => formatBytesForLocale(n, locale);
  const retry = (
    <Button
      size="sm"
      icon={<RefreshCw size={15} aria-hidden />}
      onClick={onRefresh}
      disabled={refreshing}
    >
      {ts("retry")}
    </Button>
  );

  switch (view.kind) {
    case "signed-out":
      return null;
    case "loading":
      return (
        <div aria-busy="true" {...stylex.props(s.stack)}>
          <span role="status" {...stylex.props(s.srOnly)}>
            {ts("loading")}
          </span>
          <Skeleton width={160} height={14} />
          <Skeleton height={compact ? 8 : 14} />
          {compact ? null : (
            <div {...stylex.props(s.loadingStats)}>
              <Skeleton height={44} />
              <Skeleton height={44} />
              <Skeleton height={44} />
            </div>
          )}
        </div>
      );
    case "error":
      return (
        <Notice
          role="alert"
          icon={<TriangleAlert size={18} />}
          title={ts("errorTitle")}
          detail={ts("errorDetail")}
          actions={retry}
        />
      );
    case "session-expired":
      return (
        <Notice
          icon={<Lock size={18} />}
          title={ts("expiredTitle")}
          detail={ts("expiredDetail")}
          actions={
            <a href={signInAgainHref} {...buttonProps({ variant: "pink", size: "sm" })}>
              {ts("signInAgain")}
            </a>
          }
        />
      );
    case "not-available":
      return (
        <Notice
          icon={<Info size={18} />}
          title={ts("notAvailableTitle")}
          detail={ts("notAvailableDetail")}
        />
      );
    case "beta-unavailable":
      return <Notice icon={<Lock size={18} />} title={ts("betaTitle")} detail={ts("betaDetail")} />;
    case "usage": {
      const { usage } = view;
      const over = isOverQuota(usage);
      const stale = view.staleSince !== null;
      // A server may run with no cap (`capacityBytes` null): it has used space to report and
      // nothing to measure it against, so no plan line, bar or "available". 0 is a real cap.
      const capped =
        usage.capacityBytes === null || usage.availableBytes === null
          ? null
          : { capacity: bytes(usage.capacityBytes), available: bytes(usage.availableBytes) };
      const used = bytes(usage.usedBytes);
      const reserved = bytes(usage.reservedBytes);
      const stat = (key: string, value: string, sub?: string, red = false): ReactNode => (
        <div {...stylex.props(s.stat)}>
          <dt {...stylex.props(s.statKey)}>{key}</dt>
          <dd {...stylex.props(s.statValue, red && s.statValueOver)}>{value}</dd>
          {sub ? <dd {...stylex.props(s.statSub)}>{sub}</dd> : null}
        </div>
      );
      return (
        <div data-stale={stale || undefined} {...stylex.props(s.stack)}>
          {capped && plan && (
            <PlanLine
              plan={plan}
              capacity={capped.capacity}
              stale={stale}
              paused={view.suspended}
            />
          )}
          {capped && (
            <UsageBar
              segments={barSegments(usage)}
              label={ts("barLabel", { used, reserved, capacity: capped.capacity })}
              over={over}
            />
          )}
          <dl {...stylex.props(s.stats, !capped && s.statsSingle)}>
            {stat(ts("used"), used, undefined, over)}
            {capped && stat(t("inProgress"), reserved, ts("reserved"))}
            {capped && stat(ts("available"), capped.available)}
          </dl>
          {usage.pendingUploads > 0 && (
            <p {...stylex.props(s.pending)}>
              <span aria-hidden {...stylex.props(s.dot)} />
              {t("pendingUploads", { count: usage.pendingUploads })}
            </p>
          )}
          {stale && view.staleSince !== null && (
            <Notice
              tone="warn"
              icon={<Info size={18} />}
              title={t("staleTitle", { age: ageLabel(ts, view.staleSince, now) })}
              detail={t("staleBody")}
              actions={
                <Button
                  size="sm"
                  icon={<RefreshCw size={15} aria-hidden />}
                  onClick={onRefresh}
                  disabled={refreshing}
                >
                  {ts("refresh")}
                </Button>
              }
            />
          )}
          {view.suspended && (
            <Notice
              icon={<Pause size={18} />}
              title={ts("suspendedTitle")}
              detail={ts("suspendedDetail")}
            />
          )}
          {over && (
            <Notice
              tone="danger"
              icon={<TriangleAlert size={18} />}
              title={t("overQuotaTitle")}
              detail={t("overQuotaDetail")}
            />
          )}
          {isAlmostFull(usage) && (
            <Notice
              tone="warn"
              icon={<TriangleAlert size={18} />}
              title={t("almostFullTitle")}
              detail={t("almostFullDetail")}
            />
          )}
          <p {...stylex.props(s.footnote)}>{ts("limits", { perVideo: bytes(MAX_VIDEO_BYTES) })}</p>
        </div>
      );
    }
  }
}

const s = stylex.create({
  stack: { display: "flex", flexDirection: "column", gap: "16px" },
  stats: {
    display: "grid",
    gridTemplateColumns: { default: "repeat(3, minmax(0, 1fr))", [screen.mobile]: "1fr" },
    gap: "10px",
    margin: 0,
  },
  statsSingle: { gridTemplateColumns: "minmax(0, 1fr)" },
  stat: {
    minWidth: 0,
    paddingBlock: "11px",
    paddingInline: "13px",
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: kl.bd,
    borderRadius: "10px",
    backgroundColor: kl.bg2,
  },
  statKey: {
    fontFamily: kl.fontMono,
    fontSize: "10px",
    letterSpacing: "0.12em",
    textTransform: "uppercase",
    color: kl.faint,
  },
  statValue: {
    margin: 0,
    marginTop: "5px",
    fontFamily: kl.fontMono,
    fontSize: "16px",
    fontWeight: 500,
    color: kl.tx,
  },
  statValueOver: { color: tone.red },
  statSub: { marginTop: "3px", fontSize: "11.5px", lineHeight: 1.35, color: kl.faint },
  pending: {
    display: "flex",
    alignItems: "center",
    gap: "8px",
    margin: 0,
    fontSize: "13px",
    color: kl.dim,
  },
  dot: { width: "7px", height: "7px", borderRadius: "50%", backgroundColor: kl.pink },
  footnote: { margin: 0, fontSize: "12.5px", color: kl.faint },
  srOnly: {
    position: "absolute",
    width: "1px",
    height: "1px",
    overflow: "hidden",
    clip: "rect(0 0 0 0)",
    whiteSpace: "nowrap",
  },
  loadingStats: {
    display: "grid",
    gridTemplateColumns: "repeat(3, 1fr)",
    gap: "12px",
  },
});
