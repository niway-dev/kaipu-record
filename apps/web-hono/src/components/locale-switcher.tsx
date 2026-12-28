import * as stylex from "@stylexjs/stylex";
import { useLocale, useSetLocale, useTranslations, type Locale } from "@kaipu/i18n";

const s = stylex.create({
  select: {
    borderRadius: "calc(0.625rem - 2px)",
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: "var(--kaipu-border-light)",
    backgroundColor: "transparent",
    paddingLeft: "0.5rem",
    paddingRight: "0.5rem",
    paddingTop: "0.25rem",
    paddingBottom: "0.25rem",
    fontSize: "0.875rem",
    lineHeight: "1.25rem",
    color: "var(--kaipu-text-primary)",
  },
});

/** Compact language picker. Writes the cookie + re-runs the root loader via the provider. */
export function LocaleSwitcher() {
  const locale = useLocale();
  const setLocale = useSetLocale();
  const t = useTranslations("settings");
  return (
    <select
      aria-label={t("language")}
      value={locale}
      onChange={(e) => setLocale(e.target.value as Locale)}
      {...stylex.props(s.select)}
    >
      <option value="es">{t("spanish")}</option>
      <option value="en">{t("english")}</option>
    </select>
  );
}
