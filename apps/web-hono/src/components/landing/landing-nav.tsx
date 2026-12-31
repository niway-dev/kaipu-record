import { Link, useRouteContext } from "@tanstack/react-router";
import * as stylex from "@stylexjs/stylex";
import { KaipuLogo } from "@kaipu/brand";
import { useTranslations } from "@kaipu/i18n";
import { LocaleSwitcher } from "../locale-switcher";
import { ThemeToggle } from "../theme-toggle";

const s = stylex.create({
  nav: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    paddingLeft: "1.5rem",
    paddingRight: "1.5rem",
    paddingTop: "1rem",
    paddingBottom: "1rem",
  },
  brand: {
    display: "flex",
    alignItems: "center",
    gap: "0.5rem",
    fontWeight: 700,
    color: "var(--kaipu-text-primary)",
  },
  actions: {
    display: "flex",
    alignItems: "center",
    gap: "0.75rem",
  },
  // Text links in the nav. Hover is gated on `(hover: hover)`, as Tailwind's `hover:` variant is.
  link: {
    fontSize: "0.875rem",
    lineHeight: "1.25rem",
    fontWeight: 500,
    textUnderlineOffset: "4px",
    color: {
      default: "var(--kaipu-text-secondary)",
      "@media (hover: hover)": {
        default: "var(--kaipu-text-secondary)",
        ":hover": "var(--kaipu-text-primary)",
      },
    },
    textDecorationLine: {
      default: "none",
      "@media (hover: hover)": { default: "none", ":hover": "underline" },
    },
    transitionProperty: "color, background-color, border-color, text-decoration-color",
    transitionDuration: "150ms",
    transitionTimingFunction: "cubic-bezier(0.4, 0, 0.2, 1)",
  },
  // The filled call-to-action buttons, both sign-in-state variants.
  cta: {
    borderRadius: "0.625rem",
    paddingLeft: "1rem",
    paddingRight: "1rem",
    paddingTop: "0.5rem",
    paddingBottom: "0.5rem",
    fontSize: "0.875rem",
    lineHeight: "1.25rem",
    fontWeight: 600,
    color: "#fff",
    backgroundColor: {
      default: "var(--kaipu-accent-primary)",
      "@media (hover: hover)": {
        default: "var(--kaipu-accent-primary)",
        ":hover": "var(--kaipu-accent-primary-hover)",
      },
    },
    transitionProperty: "color, background-color, border-color, text-decoration-color",
    transitionDuration: "150ms",
    transitionTimingFunction: "cubic-bezier(0.4, 0, 0.2, 1)",
  },
});

export function LandingNav() {
  const t = useTranslations("landing");
  const tRoadmap = useTranslations("roadmap");
  const { hasSessionCookie } = useRouteContext({ from: "__root__" });
  return (
    <nav {...stylex.props(s.nav)}>
      <Link to="/" {...stylex.props(s.brand)}>
        <KaipuLogo use="product" size={24} />
        {t("navBrand")}
      </Link>
      <div {...stylex.props(s.actions)}>
        <Link to="/features" {...stylex.props(s.link)}>
          {t("homeNavFeatures")}
        </Link>
        <Link to="/roadmap" {...stylex.props(s.link)}>
          {tRoadmap("navLabel")}
        </Link>
        <ThemeToggle />
        <LocaleSwitcher />
        {/* Plain anchors: these pages are the Kaipu Cloud app's, not routes of this website. */}
        {hasSessionCookie ? (
          <a href="/videos" {...stylex.props(s.cta)}>
            {t("navDashboard")}
          </a>
        ) : (
          <a href="/auth/login" {...stylex.props(s.link)}>
            {t("navSignIn")}
          </a>
        )}
        {/* Routed rather than a bare anchor: the nav also renders off the landing page. */}
        <Link to="/" hash="download" {...stylex.props(s.cta)}>
          {t("navDownload")}
        </Link>
      </div>
    </nav>
  );
}
