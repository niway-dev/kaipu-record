import type { ReactNode } from "react";
import * as stylex from "@stylexjs/stylex";

import { screen } from "../app/app.stylex";
import { kl } from "../auth/auth.stylex";

/** A recessed form inside a card: its own h3 title and one line of context, then the fields. */
export function FormPanel({
  title,
  intro,
  children,
}: {
  title: ReactNode;
  intro?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div {...stylex.props(s.panel)}>
      <h3 {...stylex.props(s.title)}>{title}</h3>
      {intro ? <p {...stylex.props(s.intro)}>{intro}</p> : null}
      {children}
    </div>
  );
}

const s = stylex.create({
  panel: {
    marginTop: "18px",
    padding: { default: "18px", [screen.mobile]: "14px" },
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: kl.bd,
    borderRadius: "12px",
    backgroundColor: kl.bg2,
  },
  title: { margin: 0, marginBottom: "4px", fontSize: "14.5px", fontWeight: 600, color: kl.tx },
  intro: { margin: 0, marginBottom: "14px", fontSize: "13px", lineHeight: 1.45, color: kl.dim },
});
