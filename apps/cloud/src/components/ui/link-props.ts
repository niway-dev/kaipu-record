import * as stylex from "@stylexjs/stylex";

import { kl } from "../auth/auth.stylex";

/** Pink inline action text ("Manage →"). Use on an <a>, a <Link> or a <button>. */
export const textLinkProps = () => stylex.props(s.text);
/** Faint inline action text ("Dismiss"). */
export const quietLinkProps = () => stylex.props(s.quiet);

const base = {
  outline: "none",
  padding: 0,
  borderStyle: "none",
  borderRadius: "4px",
  backgroundColor: "transparent",
  fontFamily: "inherit",
  textDecoration: "none",
  cursor: "pointer",
  boxShadow: { default: null, ":focus-visible": "0 0 0 3px rgba(246, 5, 92, 0.18)" },
} as const;

const s = stylex.create({
  text: {
    ...base,
    color: { default: kl.pinkTx, ":hover": kl.pink },
    fontSize: "13.5px",
    fontWeight: 600,
    whiteSpace: "nowrap",
  },
  quiet: { ...base, color: { default: kl.faint, ":hover": kl.tx }, fontSize: "13px" },
});
