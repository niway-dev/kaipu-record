import { useId, type ReactNode } from "react";
import * as stylex from "@stylexjs/stylex";

import { screen } from "../app/app.stylex";
import { kl } from "../auth/auth.stylex";
import { tone } from "../app/app.stylex";

/** A flat data card: hairline border, no glow. `title` renders as the card's h2. */
export function Card({
  title,
  action,
  danger,
  children,
}: {
  title?: ReactNode;
  action?: ReactNode;
  /** A red border, for what cannot be undone. */
  danger?: boolean;
  children?: ReactNode;
}) {
  const id = useId();
  return (
    <section aria-labelledby={title ? id : undefined} {...stylex.props(s.card, danger && s.danger)}>
      {title ? (
        <div {...stylex.props(s.head)}>
          <h2 id={id} {...stylex.props(s.title)}>
            {title}
          </h2>
          {action}
        </div>
      ) : null}
      {children}
    </section>
  );
}

const s = stylex.create({
  card: {
    boxSizing: "border-box",
    minWidth: 0,
    padding: { default: "22px", [screen.mobile]: "18px" },
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: kl.bd,
    borderRadius: "16px",
    backgroundColor: kl.card,
  },
  danger: { borderColor: tone.redEdge },
  head: {
    display: "flex",
    alignItems: "center",
    flexWrap: "wrap",
    gap: "10px",
    marginBottom: "16px",
  },
  title: {
    flex: "1",
    margin: 0,
    fontSize: "16.5px",
    fontWeight: 600,
    letterSpacing: "-0.015em",
    color: kl.tx,
  },
});
