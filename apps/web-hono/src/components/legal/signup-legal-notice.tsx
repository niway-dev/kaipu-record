import { Link } from "@tanstack/react-router";
import * as stylex from "@stylexjs/stylex";
import { useTranslations } from "@kaipu/i18n";
import { LEGAL_DOCUMENTS } from "./legal-config";

const s = stylex.create({
  appText: {
    fontSize: "0.75rem",
    lineHeight: 1.625,
    color: "var(--kaipu-text-muted)",
  },
  inheritText: {
    margin: 0,
    fontSize: "0.75rem",
    lineHeight: 1.625,
  },
  appLink: {
    textDecorationLine: "underline",
    textUnderlineOffset: "2px",
  },
  inheritLink: {
    color: "var(--kl-pink-tx)",
    textUnderlineOffset: "2px",
    // Underline on hover only where a pointer exists, as Tailwind's `hover:` variant does.
    textDecorationLine: {
      default: "none",
      "@media (hover: hover)": {
        default: "none",
        ":hover": "underline",
      },
    },
  },
});

export function SignupLegalNotice({
  messageKey = "signupNotice",
  tone = "app",
}: {
  /**
   * `googleSignupNotice` under the Google button: "By continuing with Google…" (NIW2-219, Q9).
   * `signinNotice` on the sign-in tab: the short "By continuing you agree to the Terms…" line.
   */
  messageKey?: "signupNotice" | "googleSignupNotice" | "signinNotice";
  /**
   * `app` uses the app theme's muted text. `inherit` takes the colour of the surrounding page —
   * the auth pages, which draw with the landing's `--kl-*` palette in both themes — and links in
   * its pink-for-text.
   */
  tone?: "app" | "inherit";
}) {
  const t = useTranslations("legal");
  const textStyle = tone === "app" ? s.appText : s.inheritText;
  const linkStyle = tone === "app" ? s.appLink : s.inheritLink;
  const legalLink = (to: (typeof LEGAL_DOCUMENTS)[keyof typeof LEGAL_DOCUMENTS]) => {
    function LegalLink(chunks: React.ReactNode) {
      return (
        <Link to={to} target="_blank" rel="noopener noreferrer" {...stylex.props(linkStyle)}>
          {chunks}
        </Link>
      );
    }
    return LegalLink;
  };
  return (
    <p {...stylex.props(textStyle)}>
      {t.rich(messageKey, {
        terms: legalLink(LEGAL_DOCUMENTS.terms),
        cloud: legalLink(LEGAL_DOCUMENTS.cloud),
        privacy: legalLink(LEGAL_DOCUMENTS.privacy),
      })}
    </p>
  );
}
