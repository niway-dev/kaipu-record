import * as stylex from "@stylexjs/stylex";

import { screen } from "../app/app.stylex";
import { kl } from "../auth/auth.stylex";

/** A pulsing placeholder block. Width and height come from the caller. */
export function Skeleton({ width = "100%", height }: { width?: string | number; height: number }) {
  return (
    <div
      data-loading
      {...stylex.props(s.skeleton)}
      // Sizes vary per call site; they are layout, not theme.
      style={{ width, height }}
    />
  );
}

const pulse = stylex.keyframes({
  "0%, 100%": { opacity: 0.45 },
  "50%": { opacity: 0.9 },
});

const s = stylex.create({
  skeleton: {
    borderRadius: "6px",
    backgroundColor: kl.card2,
    animationName: { default: pulse, [screen.reducedMotion]: "none" },
    animationDuration: "1.4s",
    animationTimingFunction: "ease-in-out",
    animationIterationCount: "infinite",
  },
});
