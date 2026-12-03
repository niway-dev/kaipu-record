import { Link } from "@tanstack/react-router";
import * as stylex from "@stylexjs/stylex";
import { KaipuLogo } from "@kaipu/brand";
import { useTranslations } from "@kaipu/i18n";

import { LegalLinks } from "@/components/legal/legal-links";

const s = stylex.create({
  footer: {
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: "var(--kaipu-border)",
    paddingLeft: "1.5rem",
    paddingRight: "1.5rem",
    paddingTop: "2rem",
    paddingBottom: "2rem",
    textAlign: "center",
    fontSize: "0.875rem",
    lineHeight: "1.25rem",
    color: "var(--kaipu-text-muted)",
  },
  brand: {
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    gap: "0.5rem",
    fontWeight: 600,
    color: "var(--kaipu-text-secondary)",
  },
  // `margin: 0` on the paragraphs: the top margin alone would leave the browser's bottom margin.
  signature: {
    margin: 0,
    marginTop: "0.5rem",
    fontWeight: 500,
    color: "var(--kaipu-text-secondary)",
  },
  tagline: {
    margin: 0,
    marginTop: "0.25rem",
  },
  links: {
    marginTop: "1.25rem",
    display: "flex",
    justifyContent: "center",
    gap: "1rem",
  },
  legal: {
    marginTop: "0.75rem",
  },
  link: {
    textUnderlineOffset: "4px",
    textDecorationLine: {
      default: "none",
      ":focus-visible": "underline",
      "@media (hover: hover)": { default: "none", ":hover": "underline" },
    },
  },
});

export function Footer() {
  const t = useTranslations("landing");
  const tRoadmap = useTranslations("roadmap");
  return (
    <footer {...stylex.props(s.footer)}>
      <span {...stylex.props(s.brand)}>
        <KaipuLogo use="micro" size={16} /> {t("navBrand")} Record
      </span>
      <p {...stylex.props(s.signature)}>{t("footerSignature")}</p>
      <p {...stylex.props(s.tagline)}>{t("footerTagline")}</p>
      <div {...stylex.props(s.links)}>
        <Link to="/features" {...stylex.props(s.link)}>
          {t("homeNavFeatures")}
        </Link>
        <Link to="/roadmap" {...stylex.props(s.link)}>
          {tRoadmap("navLabel")}
        </Link>
      </div>
      <div {...stylex.props(s.legal)}>
        <LegalLinks />
      </div>
    </footer>
  );
}
