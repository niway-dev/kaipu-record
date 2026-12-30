import type { ReactNode } from "react";
import * as stylex from "@stylexjs/stylex";

import { kl } from "../auth/auth.stylex";

/**
 * The moment surface: radial pink glow and the 22px dot grid. "Glow where there is a moment,
 * never where there is a task": first visit, empty states. Never on data.
 */
export function GlowBox({ accent = false, children }: { accent?: boolean; children: ReactNode }) {
  return (
    <div {...stylex.props(s.box, accent && s.accent)}>
      <div aria-hidden {...stylex.props(s.glow)} />
      <div aria-hidden {...stylex.props(s.dots)} />
      <div {...stylex.props(s.body)}>{children}</div>
    </div>
  );
}

const s = stylex.create({
  box: {
    position: "relative",
    overflow: "hidden",
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: kl.bd,
    borderRadius: "16px",
    backgroundColor: kl.card,
  },
  accent: { borderColor: "rgba(246, 5, 92, 0.3)" },
  glow: {
    position: "absolute",
    inset: 0,
    pointerEvents: "none",
    backgroundImage: "radial-gradient(60% 80% at 15% 20%, rgba(246, 5, 92, 0.11), transparent 70%)",
  },
  dots: {
    position: "absolute",
    inset: 0,
    pointerEvents: "none",
    backgroundImage: "radial-gradient(var(--kl-dot) 1px, transparent 1px)",
    backgroundSize: "22px 22px",
  },
  body: { position: "relative" },
});
