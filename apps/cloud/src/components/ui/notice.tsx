import type { ReactNode } from "react";
import * as stylex from "@stylexjs/stylex";

import { screen, tone } from "../app/app.stylex";
import { kl } from "../auth/auth.stylex";

export type NoticeTone = "neutral" | "warn" | "danger" | "pink";

const NOTICE = {
  neutral: ["neutral", "iconNeutral"],
  warn: ["warn", "iconWarn"],
  danger: ["danger", "iconDanger"],
  pink: ["pink", "iconPink"],
} as const;

/**
 * A passive message on the page, never a toast: the page shows state, not events. `role` is
 * "status" by default; pass "alert" only for a failure the visitor has to act on.
 */
export function Notice({
  tone: t = "neutral",
  icon,
  title,
  detail,
  actions,
  role = "status",
}: {
  tone?: NoticeTone;
  icon?: ReactNode;
  title: ReactNode;
  detail?: ReactNode;
  actions?: ReactNode;
  role?: "status" | "alert";
}) {
  const [box, iconTone] = NOTICE[t];
  return (
    <div role={role} {...stylex.props(s.notice, s[box])}>
      {icon ? (
        <span aria-hidden {...stylex.props(s.icon, s[iconTone])}>
          {icon}
        </span>
      ) : null}
      <div {...stylex.props(s.body)}>
        <p {...stylex.props(s.title)}>{title}</p>
        {detail ? <p {...stylex.props(s.detail)}>{detail}</p> : null}
        {actions ? <div {...stylex.props(s.actions)}>{actions}</div> : null}
      </div>
    </div>
  );
}

const s = stylex.create({
  notice: {
    display: "flex",
    flexWrap: { default: "nowrap", [screen.mobile]: "wrap" },
    alignItems: "flex-start",
    gap: "13px",
    paddingBlock: "14px",
    paddingInline: "15px",
    borderWidth: "1px",
    borderStyle: "solid",
    borderRadius: "12px",
  },
  neutral: { backgroundColor: kl.bg2, borderColor: kl.bd },
  warn: { backgroundColor: tone.amberSoft, borderColor: tone.amberEdge },
  danger: { backgroundColor: tone.redSoft, borderColor: tone.redEdge },
  pink: { backgroundColor: tone.pinkSoft, borderColor: tone.pinkEdge },
  icon: { display: "flex", flexShrink: 0, marginTop: "1px" },
  iconNeutral: { color: kl.dim },
  iconWarn: { color: tone.amber },
  iconDanger: { color: tone.red },
  iconPink: { color: kl.pinkTx },
  body: { flex: "1", minWidth: 0 },
  title: { margin: 0, fontSize: "14.5px", fontWeight: 600, color: kl.tx },
  detail: {
    margin: 0,
    marginTop: "4px",
    fontSize: "13.5px",
    lineHeight: 1.5,
    color: kl.dim,
    textWrap: "pretty",
  },
  actions: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: "8px",
    marginTop: "12px",
  },
});
