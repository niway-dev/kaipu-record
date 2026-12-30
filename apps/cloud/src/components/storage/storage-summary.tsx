import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import { useLocale, useTranslations } from "@kaipu/i18n";
import { barSegments, isAlmostFull, isOverQuota, type CapacityView } from "@kaipu/domain/capacity";

import { kl } from "../auth/auth.stylex";
import { Card } from "@/components/ui/card";
import { textLinkProps } from "@/components/ui/link-props";
import { useAccountStorage } from "@/hooks/use-account";
import { formatBytesForLocale } from "@/lib/format-bytes";

import { CloudLocked } from "./cloud-locked";
import { PlanLine, type Plan } from "./plan-line";
import { StorageView } from "./storage-view";
import { UsageBar } from "./usage-bar";

const SIGN_IN_AGAIN = "/auth/login?redirect=%2Faccount";

interface StorageSummaryViewProps {
  view: CapacityView;
  plan: Plan | null;
  refreshing: boolean;
  onRefresh(): void;
}

/**
 * One line and, under a cap, one bar. No cloud access (email not verified) is the dashed "Verify
 * your email" line. Anything else that is not a plain, healthy usage reading (loading, error,
 * expired session, stale, suspended, over quota, almost full) is the full `StorageView`, so a
 * failed request keeps its retry and can never be mistaken for "0 B used".
 */
export function StorageSummaryView({ view, plan, refreshing, onRefresh }: StorageSummaryViewProps) {
  const ta = useTranslations("account");
  const ts = useTranslations("storageCloud");
  const t = useTranslations("dashboard");
  const locale = useLocale();

  if (view.kind === "beta-unavailable") return <CloudLocked />;

  if (
    view.kind !== "usage" ||
    view.staleSince !== null ||
    view.suspended ||
    isOverQuota(view.usage) ||
    isAlmostFull(view.usage)
  ) {
    return (
      <StorageView
        view={view}
        plan={plan}
        refreshing={refreshing}
        onRefresh={onRefresh}
        signInAgainHref={SIGN_IN_AGAIN}
        compact
      />
    );
  }

  const { usage } = view;
  const bytes = (n: number): string => formatBytesForLocale(n, locale);
  const used = bytes(usage.usedBytes);
  const capacity = usage.capacityBytes === null ? null : bytes(usage.capacityBytes);
  return (
    <div>
      {capacity !== null && (
        <>
          {plan && <PlanLine plan={plan} capacity={capacity} />}
          <div {...stylex.props(s.bar)}>
            <UsageBar
              segments={barSegments(usage)}
              label={ts("barLabel", { used, reserved: bytes(usage.reservedBytes), capacity })}
              over={false}
              compact
            />
          </div>
        </>
      )}
      <div {...stylex.props(s.row, capacity === null && s.rowAlone)}>
        <p {...stylex.props(s.used)}>
          {capacity === null
            ? t("storageSummaryNoCap", { used })
            : t("storageSummary", { used, capacity })}
        </p>
        {usage.pendingUploads > 0 ? (
          <p {...stylex.props(s.pending)}>
            {ta("pendingUploads", { count: usage.pendingUploads })}
          </p>
        ) : null}
      </div>
    </div>
  );
}

export function StorageSummary() {
  const ts = useTranslations("storageCloud");
  const t = useTranslations("dashboard");
  const storage = useAccountStorage();
  return (
    <Card
      title={ts("pageTitle")}
      action={
        <Link to="/account/storage" {...textLinkProps()}>
          {t("storageManage")}
          <span aria-hidden> →</span>
        </Link>
      }
    >
      <StorageSummaryView
        view={storage.view}
        plan={storage.plan}
        refreshing={storage.refreshing}
        onRefresh={storage.refresh}
      />
    </Card>
  );
}

const s = stylex.create({
  bar: { marginTop: "14px" },
  row: {
    display: "flex",
    flexWrap: "wrap",
    justifyContent: "space-between",
    gap: "10px",
    marginTop: "9px",
  },
  rowAlone: { marginTop: 0 },
  used: { margin: 0, fontFamily: kl.fontMono, fontSize: "12.5px", color: kl.dim },
  pending: { margin: 0, fontFamily: kl.fontMono, fontSize: "12px", color: kl.faint },
});
