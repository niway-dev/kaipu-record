import type { ReactNode } from "react";
import * as stylex from "@stylexjs/stylex";

import { tone } from "../app/app.stylex";
import { kl } from "../auth/auth.stylex";

export type TagTone = "neutral" | "pink" | "ok" | "warn";

/** A small mono badge. The words carry the meaning; colour only repeats it. */
export function Tag({ tone: t = "neutral", children }: { tone?: TagTone; children: ReactNode }) {
  return <span {...stylex.props(s.tag, s[t])}>{children}</span>;
}

const s = stylex.create({
  tag: {
    display: "inline-flex",
    alignItems: "center",
    paddingBlock: "2px",
    paddingInline: "7px",
    borderWidth: "1px",
    borderStyle: "solid",
    borderRadius: "5px",
    fontFamily: kl.fontMono,
    fontSize: "10px",
    fontWeight: 600,
    letterSpacing: "0.1em",
    lineHeight: 1.5,
    textTransform: "uppercase",
    whiteSpace: "nowrap",
  },
  neutral: { color: kl.faint, backgroundColor: "transparent", borderColor: kl.bd2 },
  pink: { color: kl.pinkTx, backgroundColor: tone.pinkSoft, borderColor: tone.pinkEdge },
  ok: { color: tone.green, backgroundColor: tone.greenSoft, borderColor: tone.greenEdge },
  warn: { color: tone.amber, backgroundColor: tone.amberSoft, borderColor: tone.amberEdge },
});
