import { Link } from "@tanstack/react-router";
import * as stylex from "@stylexjs/stylex";
import { useTranslations } from "@kaipu/i18n";
import { LEGAL_DOCUMENTS } from "./legal-config";

const s = stylex.create({
  text: {
    margin: 0,
    fontSize: "0.75rem",
    lineHeight: 1.625,
  },
  link: {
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
}: {
  /**
   * `googleSignupNotice` under the Google button: "By continuing with Google…" (NIW2-219, Q9).
   * `signinNotice` on the sign-in tab: the short "By continuing you agree to the Terms…" line.
   */
  messageKey?: "signupNotice" | "googleSignupNotice" | "signinNotice";
}) {
  const t = useTranslations("legal");
  const legalLink = (to: (typeof LEGAL_DOCUMENTS)[keyof typeof LEGAL_DOCUMENTS]) => {
    function LegalLink(chunks: React.ReactNode) {
      return (
        <Link to={to} target="_blank" rel="noopener noreferrer" {...stylex.props(s.link)}>
          {chunks}
        </Link>
      );
    }
    return LegalLink;
  };
  return (
    <p {...stylex.props(s.text)}>
      {t.rich(messageKey, {
        terms: legalLink(LEGAL_DOCUMENTS.terms),
        cloud: legalLink(LEGAL_DOCUMENTS.cloud),
        privacy: legalLink(LEGAL_DOCUMENTS.privacy),
      })}
    </p>
  );
}
