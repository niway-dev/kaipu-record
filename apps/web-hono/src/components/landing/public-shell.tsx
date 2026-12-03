import type { ReactNode } from "react";
import * as stylex from "@stylexjs/stylex";

import { LandingNav } from "./landing-nav";
import { Footer } from "./footer";
import { useRouteContext } from "@tanstack/react-router";

const s = stylex.create({
  shell: {
    minHeight: "100vh",
    backgroundColor: "var(--kaipu-bg-app)",
    color: "var(--kaipu-text-primary)",
  },
});

/**
 * Chrome for every public page: the marketing nav, the marketing footer, and the
 * landing theme (the site cookie, read on the server through the root context). Routes that render this must declare
 * `staticData: { shell: "marketing" }` so the root document stands down —
 * otherwise the page gets this header *and* the app one.
 */
export function PublicShell({ children }: { children: ReactNode }) {
  const { landingTheme: theme } = useRouteContext({ from: "__root__" });
  return (
    <div data-theme={theme === "light" ? "light" : undefined} {...stylex.props(s.shell)}>
      <LandingNav />
      {children}
      <Footer />
    </div>
  );
}
