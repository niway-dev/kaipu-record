import type { ButtonHTMLAttributes, ReactNode } from "react";
import * as stylex from "@stylexjs/stylex";

import { kl } from "../auth/auth.stylex";

/** A square, icon-only button. `label` is its accessible name and tooltip. */
export function IconButton({
  label,
  children,
  ...rest
}: { label: string; children: ReactNode } & Omit<
  ButtonHTMLAttributes<HTMLButtonElement>,
  "className" | "style" | "aria-label"
>) {
  return (
    <button type="button" aria-label={label} title={label} {...rest} {...stylex.props(s.button)}>
      {children}
    </button>
  );
}

const s = stylex.create({
  button: {
    outline: "none",
    boxShadow: { default: null, ":focus-visible": "0 0 0 3px rgba(246, 5, 92, 0.18)" },
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
    width: "36px",
    height: "36px",
    padding: 0,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: { default: kl.bd, ":focus-visible": kl.pink },
    borderRadius: "9px",
    backgroundColor: { default: "transparent", ":hover": kl.card2 },
    color: kl.dim,
    cursor: { default: "pointer", ":disabled": "not-allowed" },
    opacity: { default: 1, ":disabled": 0.5 },
  },
});
