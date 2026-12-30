import * as stylex from "@stylexjs/stylex";
import { SUPPORTED_LOCALES, useLocale, useSetLocale, useTranslations } from "@kaipu/i18n";

import { kl } from "../auth/auth.stylex";

export function LocaleToggle() {
  const t = useTranslations("dashboard");
  const locale = useLocale();
  const setLocale = useSetLocale();
  return (
    <div role="group" aria-label={t("languageTitle")} {...stylex.props(s.group)}>
      {SUPPORTED_LOCALES.map((code) => (
        <button
          key={code}
          type="button"
          aria-pressed={code === locale}
          onClick={() => setLocale(code)}
          {...stylex.props(s.option, code === locale && s.active)}
        >
          {code.toUpperCase()}
        </button>
      ))}
    </div>
  );
}

const s = stylex.create({
  group: {
    display: "flex",
    gap: "2px",
    padding: "2px",
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: kl.bd,
    borderRadius: "8px",
  },
  option: {
    outline: { default: "none", ":focus-visible": "2px solid #f6055c" },
    outlineOffset: "2px",
    height: "30px",
    paddingInline: "9px",
    borderStyle: "none",
    borderRadius: "6px",
    backgroundColor: "transparent",
    color: kl.faint,
    fontFamily: kl.fontMono,
    fontSize: "11px",
    fontWeight: 600,
    cursor: "pointer",
  },
  active: { backgroundColor: kl.card2, color: kl.tx },
});
