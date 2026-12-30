import type { ReactNode } from "react";
import * as stylex from "@stylexjs/stylex";

/** A page's column: heading, notices and cards, 16px apart. */
export function PageStack({ children }: { children: ReactNode }) {
  return <div {...stylex.props(s.page)}>{children}</div>;
}

const s = stylex.create({
  page: { display: "flex", flexDirection: "column", gap: "16px", minWidth: 0 },
});
