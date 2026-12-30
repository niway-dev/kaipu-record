import * as stylex from "@stylexjs/stylex";
import { useTranslations } from "@kaipu/i18n";

import { kl } from "../auth/auth.stylex";

/** Pages of the website, not of this app: plain links, shown only where the website is in front. */
export const LEGAL_PATHS = {
  terms: "/legal/terms-and-conditions",
  cloud: "/legal/cloud-terms",
  privacy: "/legal/privacy-policy",
} as const;

const s = stylex.create({
  text: {
    margin: 0,
    fontSize: "0.75rem",
    lineHeight: 1.625,
  },
  link: {
    color: kl.pinkTx,
    textUnderlineOffset: "2px",
    // Underline on hover only where a pointer exists.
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
  messageKey,
}: {
  /**
   * `signupNotice` under the sign-up form, `googleSignupNotice` under the Google button,
   * `signinNotice` on the sign-in tab.
   */
  messageKey: "signupNotice" | "googleSignupNotice" | "signinNotice";
}) {
  const t = useTranslations("legal");
  const legalLink = (href: string) => {
    function LegalLink(chunks: React.ReactNode) {
      return (
        <a href={href} target="_blank" rel="noopener noreferrer" {...stylex.props(s.link)}>
          {chunks}
        </a>
      );
    }
    return LegalLink;
  };
  return (
    <p {...stylex.props(s.text)}>
      {t.rich(messageKey, {
        terms: legalLink(LEGAL_PATHS.terms),
        cloud: legalLink(LEGAL_PATHS.cloud),
        privacy: legalLink(LEGAL_PATHS.privacy),
      })}
    </p>
  );
}
