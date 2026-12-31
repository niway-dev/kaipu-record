import { Link } from "@tanstack/react-router";
import * as stylex from "@stylexjs/stylex";
import { useTranslations } from "@kaipu/i18n";
import { LEGAL_DOCUMENTS, type LegalDocumentId } from "./legal-config";

const s = stylex.create({
  nav: {
    display: "flex",
    flexWrap: "wrap",
    justifyContent: "center",
    columnGap: "1.25rem",
    rowGap: "0.5rem",
    fontSize: "0.875rem",
    lineHeight: "1.25rem",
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

export function LegalLinks() {
  const t = useTranslations("legal");
  return (
    <nav aria-label={t("navigation")} {...stylex.props(s.nav)}>
      {(Object.keys(LEGAL_DOCUMENTS) as LegalDocumentId[]).map((id) => (
        <Link key={id} to={LEGAL_DOCUMENTS[id]} {...stylex.props(s.link)}>
          {t(`${id}.title`)}
        </Link>
      ))}
    </nav>
  );
}
