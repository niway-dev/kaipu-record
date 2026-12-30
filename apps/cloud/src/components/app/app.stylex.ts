import * as stylex from "@stylexjs/stylex";

/**
 * State colours of the signed-in pages (design: "Kaipu Dashboard.dc.html"). They read on both
 * themes as they are, so they are literal rather than tokens. Surfaces and text use `kl` from the
 * sign-in pages: it is the same palette.
 */
export const tone = stylex.defineConsts({
  red: "#ef4444",
  redSoft: "rgba(239, 68, 68, 0.07)",
  redEdge: "rgba(239, 68, 68, 0.38)",
  amber: "#d97706",
  amberSoft: "rgba(245, 158, 11, 0.08)",
  amberEdge: "rgba(245, 158, 11, 0.35)",
  green: "#16a34a",
  greenSoft: "rgba(34, 197, 94, 0.1)",
  greenEdge: "rgba(34, 197, 94, 0.35)",
  pinkSoft: "rgba(246, 5, 92, 0.07)",
  pinkEdge: "rgba(246, 5, 92, 0.32)",
  pinkReserved: "rgba(246, 5, 92, 0.4)",
  pinkHover: "#d4044f",
  pinkGlow: "0 12px 28px -12px rgba(246, 5, 92, 0.9)",
});

/** Below this width the sidebar becomes a top bar plus a bottom tab bar. */
export const screen = stylex.defineConsts({
  mobile: "@media (max-width: 767px)",
  reducedMotion: "@media (prefers-reduced-motion: reduce)",
});
