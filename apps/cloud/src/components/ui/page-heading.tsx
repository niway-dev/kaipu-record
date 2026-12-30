import type { ReactNode } from "react";
import * as stylex from "@stylexjs/stylex";

import { screen } from "../app/app.stylex";
import { kl } from "../auth/auth.stylex";

/** A page's opening: its h1 and one line of context. */
export function PageHeading({ title, description }: { title: ReactNode; description?: ReactNode }) {
  return (
    <header {...stylex.props(s.heading)}>
      <h1 {...stylex.props(s.title)}>{title}</h1>
      {description ? <p {...stylex.props(s.description)}>{description}</p> : null}
    </header>
  );
}

const s = stylex.create({
  heading: { marginBottom: { default: "12px", [screen.mobile]: "4px" }, minWidth: 0 },
  title: {
    margin: 0,
    fontSize: { default: "36px", [screen.mobile]: "30px" },
    fontWeight: 700,
    letterSpacing: "-0.045em",
    lineHeight: 1.05,
    color: kl.tx,
    overflowWrap: "anywhere",
  },
  description: { margin: 0, marginTop: "8px", fontSize: "15px", lineHeight: 1.5, color: kl.dim },
});
