import * as stylex from "@stylexjs/stylex";
import { Cloud } from "lucide-react";
import { useFormatter, useTranslations } from "@kaipu/i18n";
import { PLANS } from "@kaipu/domain/constants";
import type { Entitlements } from "@kaipu/domain/schemas";

import { kl } from "../auth/auth.stylex";
import { Tag } from "@/components/ui/tag";

export type Plan = Pick<Entitlements, "plan"> & { currentPeriodEnd: Date | string | null };

/** "Plan Free · 1 GB", with the stale and paused tags beside it when they apply. */
export function PlanLine({
  plan,
  capacity,
  stale = false,
  paused = false,
}: {
  plan: Plan;
  capacity: string;
  stale?: boolean;
  paused?: boolean;
}) {
  const t = useTranslations("account");
  const ts = useTranslations("storageCloud");
  const format = useFormatter();
  const planName = ts(PLANS[plan.plan].nameKey);
  const until = plan.currentPeriodEnd
    ? ` · ${t("planUntil", {
        date: format.dateTime(new Date(plan.currentPeriodEnd), { dateStyle: "medium" }),
      })}`
    : "";
  return (
    <div {...stylex.props(s.planLine)}>
      <span aria-hidden {...stylex.props(s.planIcon)}>
        <Cloud size={16} strokeWidth={1.8} />
      </span>
      <span {...stylex.props(s.planText)}>
        {ts("planLabel", { plan: planName, capacity })}
        {until}
      </span>
      {stale ? <Tag tone="warn">{ts("staleBadge")}</Tag> : null}
      {paused ? <Tag tone="warn">{t("pausedBadge")}</Tag> : null}
    </div>
  );
}

const s = stylex.create({
  planLine: { display: "flex", alignItems: "center", flexWrap: "wrap", gap: "9px", margin: 0 },
  planIcon: { display: "flex", color: kl.dim },
  planText: { fontSize: "14.5px", fontWeight: 600, color: kl.tx },
});
