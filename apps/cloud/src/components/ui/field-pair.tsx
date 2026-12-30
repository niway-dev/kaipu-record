import type { ReactNode } from "react";
import * as stylex from "@stylexjs/stylex";

import { screen } from "../app/app.stylex";

/** Two fields side by side on desktop, stacked on a phone. */
export function FieldPair({ children }: { children: ReactNode }) {
  return <div {...stylex.props(s.pair)}>{children}</div>;
}

const s = stylex.create({
  pair: {
    display: "grid",
    gridTemplateColumns: { default: "1fr 1fr", [screen.mobile]: "1fr" },
    columnGap: "12px",
  },
});
