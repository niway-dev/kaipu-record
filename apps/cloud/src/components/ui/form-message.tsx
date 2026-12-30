import type { ReactNode } from "react";
import * as stylex from "@stylexjs/stylex";

import { tone } from "../app/app.stylex";

/** A small inline status line under a form: green for done, red (role=alert) for a failure. */
export function FormMessage({ tone: t, children }: { tone: "ok" | "error"; children: ReactNode }) {
  return (
    <p role={t === "ok" ? "status" : "alert"} {...stylex.props(s.message, s[t])}>
      {children}
    </p>
  );
}

const s = stylex.create({
  message: { margin: 0, marginBottom: "12px", fontSize: "13px", lineHeight: 1.45 },
  ok: { color: tone.green },
  error: { color: tone.red },
});
