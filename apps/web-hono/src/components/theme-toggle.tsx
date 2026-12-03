import * as stylex from "@stylexjs/stylex";
import { Moon, Sun } from "lucide-react";
import { useRouteContext, useRouter } from "@tanstack/react-router";

import type { LandingTheme } from "@/lib/landing-theme";
import { setLandingTheme } from "@/server-functions/set-landing-theme";

const s = stylex.create({
  button: {
    borderRadius: "calc(0.625rem - 2px)",
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: "var(--kaipu-border-light)",
    // The button's own background: the reset in styles/base.css does not need to supply it.
    backgroundColor: "transparent",
    padding: "0.375rem",
    color: {
      default: "var(--kaipu-text-secondary)",
      "@media (hover: hover)": {
        default: "var(--kaipu-text-secondary)",
        ":hover": "var(--kaipu-text-primary)",
      },
    },
    transitionProperty: "color, background-color, border-color, text-decoration-color",
    transitionDuration: "150ms",
    transitionTimingFunction: "cubic-bezier(0.4, 0, 0.2, 1)",
  },
});
/**
 * Sun/moon button for the public pages. The choice lives in the site's theme cookie, the same one
 * the home and sign-in switches write and the root reads on the server, so every surface agrees.
 */
export function ThemeToggle() {
  const { landingTheme: theme } = useRouteContext({ from: "__root__" });
  const router = useRouter();
  const next: LandingTheme = theme === "dark" ? "light" : "dark";
  const toggle = async () => {
    await setLandingTheme({ data: next });
    await router.invalidate();
  };
  return (
    <button
      type="button"
      aria-label={theme === "dark" ? "Cambiar a tema claro" : "Cambiar a tema oscuro"}
      aria-pressed={theme === "light"}
      onClick={() => void toggle()}
      {...stylex.props(s.button)}
    >
      {theme === "dark" ? <Sun size={16} /> : <Moon size={16} />}
    </button>
  );
}
