import { useState } from "react";
import * as stylex from "@stylexjs/stylex";
import { useRouter } from "@tanstack/react-router";
import { useTranslations } from "@kaipu/i18n";

import { useDiscovery } from "@/components/app/discovery-context";
import { SignupLegalNotice } from "@/components/legal/signup-legal-notice";
import { setPrefillEmail, takePrefillEmail } from "@/lib/auth-prefill";
import { authTabHrefs, type DesktopAuthQuery } from "@/lib/desktop-auth";
import { signInOAuthErrorKey } from "@/lib/google-auth";
import { isOfficialOrigin } from "@/lib/official-origin";
import { resolvePostSignInPath } from "@/lib/post-sign-in";
import { kl } from "./auth.stylex";
import {
  AccountOptionalNote,
  AuthHeading,
  AuthLead,
  DesktopWaitingBanner,
  EmailRevealButton,
  ErrorBanner,
  InfoPanel,
  OrDivider,
  PrimaryLink,
} from "./auth-ui";
import { CheckEmail } from "./check-email";
import { GoogleButton } from "./google-button";
import SignInForm from "./sign-in-form";
import SignUpForm, { type SignUpValues } from "./sign-up-form";
import { useDesktopPlatform } from "./use-desktop-platform";

export type AuthMode = "sign-in" | "sign-up";

/**
 * The "Sign in" / "Create account" page of the design, shared by `/auth/login`, `/auth/signup`
 * and `/auth/desktop`. One layout for both tabs: the big Google button first, then "or", then the
 * email form behind "Continue with email" — it exists, but it does not compete.
 *
 * What the server does not offer (discovery) is not drawn: without Google the email form opens
 * directly, and an invite-only server says so on the sign-up tab. The form stays, because the
 * invited address signs up there.
 *
 * The tabs are links, not in-page state, so each tab has its own URL and every query parameter the
 * visitor arrived with (`redirect`, or the desktop app's `client_id`, `state`, `code_challenge`,
 * `port`) survives the switch. `desktop` is the app's query when the desktop app opened the page; it shows
 * the "Kaipu Record is waiting" banner and is forwarded with every request.
 */
export function AuthPanel({
  mode,
  redirectTo,
  desktop,
  oauthError,
  passwordUpdated,
}: {
  mode: AuthMode;
  redirectTo?: string;
  desktop?: DesktopAuthQuery;
  oauthError?: string;
  /** Set on the sign-in page right after a password reset. */
  passwordUpdated?: boolean;
}) {
  const t = useTranslations("auth");
  const router = useRouter();
  const signUp = mode === "sign-up";
  const { authMethods, signup } = useDiscovery();
  // Set by the sign-in form's "Create an account with this email"; read once, client side only.
  const [prefill] = useState(() => (signUp ? takePrefillEmail() : null));
  const [emailOpen, setEmailOpen] = useState(prefill !== null);
  const [values, setValues] = useState<Partial<SignUpValues>>({ email: prefill ?? undefined });
  const [signedUp, setSignedUp] = useState<string | null>(null);
  // Without Google there is nothing for the email form to hide behind.
  const showForm = authMethods.emailPassword && (emailOpen || !authMethods.google);
  const closeForm = authMethods.google ? () => setEmailOpen(false) : undefined;
  const platform = useDesktopPlatform(!!desktop);
  const tabs = authTabHrefs({ redirect: redirectTo, desktop });

  if (signedUp) {
    return (
      <CheckEmail
        email={signedUp}
        onChangeEmail={() => {
          setValues((v) => ({ ...v, email: signedUp }));
          setSignedUp(null);
          setEmailOpen(true);
        }}
      >
        {/* A full page load on purpose: it is what reads the session the sign-up just set. */}
        <PrimaryLink href={resolvePostSignInPath({ redirect: redirectTo })} large>
          {t("goToLibrary")}
        </PrimaryLink>
      </CheckEmail>
    );
  }

  function onSignedUp(email: string) {
    // A server that sends no email has no link to check: go straight in.
    if (!authMethods.passwordReset) {
      router.history.push(resolvePostSignInPath({ redirect: redirectTo }));
      return;
    }
    setSignedUp(email);
  }

  function createAccountWith(email: string) {
    setPrefillEmail(email);
    router.history.push(tabs.signUp);
  }

  return (
    <div>
      {desktop ? <DesktopWaitingBanner platform={platform} /> : null}
      <AuthHeading>{signUp ? t("signUpHeading") : t("signInHeading")}</AuthHeading>
      <AuthLead>{signUp ? t("signUpSubtitle") : t("signInSubtitle")}</AuthLead>
      {passwordUpdated ? <Notice>{t("resetSuccess")}</Notice> : null}

      <nav aria-label={t("authTabsLabel")} {...stylex.props(s.tabs)}>
        <TabLink href={tabs.signIn} current={!signUp} label={t("signIn")} />
        <TabLink href={tabs.signUp} current={signUp} label={t("signUp")} />
      </nav>

      {signUp && signup === "allowlist" ? <Notice>{t("signUpInviteOnly")}</Notice> : null}

      {showForm ? (
        signUp ? (
          <SignUpForm
            desktop={desktop}
            defaultValues={values}
            onBack={closeForm}
            onSignedUp={onSignedUp}
          />
        ) : (
          <SignInForm
            redirectTo={redirectTo}
            desktop={desktop}
            onBack={closeForm}
            onCreateAccount={createAccountWith}
          />
        )
      ) : (
        <>
          {authMethods.google ? (
            <GoogleButton mode={mode} redirectTo={redirectTo} desktop={desktop} />
          ) : null}
          {authMethods.google && authMethods.emailPassword ? <OrDivider /> : null}
          {authMethods.emailPassword ? (
            <EmailRevealButton onClick={() => setEmailOpen(true)}>
              {signUp ? t("signUpWithEmail") : t("continueWithEmail")}
            </EmailRevealButton>
          ) : null}
        </>
      )}

      {oauthError ? <ErrorBanner>{t(signInOAuthErrorKey(oauthError))}</ErrorBanner> : null}
      {showForm ? null : <AccountOptionalNote />}
      {isOfficialOrigin() ? (
        <div {...stylex.props(s.legal)}>
          <SignupLegalNotice
            messageKey={
              signUp ? (showForm ? "signupNotice" : "googleSignupNotice") : "signinNotice"
            }
          />
        </div>
      ) : null}
    </div>
  );
}

/** A panel above other content: the panel itself only spaces itself from what is before it. */
function Notice({ children }: { children: string }) {
  return (
    <div {...stylex.props(s.notice)}>
      <InfoPanel>{children}</InfoPanel>
    </div>
  );
}

/**
 * One tab. A real link (so it can be opened in a new tab, and works before hydration) that the
 * router takes over on a plain click. `aria-current` marks the page the visitor is on.
 */
function TabLink({ href, current, label }: { href: string; current: boolean; label: string }) {
  const router = useRouter();
  return (
    <a
      href={href}
      aria-current={current ? "page" : undefined}
      onClick={(event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        if (!current) router.history.push(href);
      }}
      {...stylex.props(s.tab, current && s.tabCurrent)}
    >
      {label}
    </a>
  );
}

const s = stylex.create({
  notice: {
    marginBottom: "14px",
  },
  tabs: {
    display: "flex",
    gap: "3px",
    marginBottom: "24px",
    padding: "3px",
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: kl.bd,
    borderRadius: "999px",
    backgroundColor: kl.card2,
  },
  tab: {
    flex: 1,
    height: "36px",
    lineHeight: "36px",
    borderRadius: "999px",
    textAlign: "center",
    fontSize: "14px",
    fontWeight: 600,
    color: { default: kl.dim, ":hover": kl.tx },
    textDecoration: "none",
    outline: { default: "none", ":focus-visible": "2px solid #f6055c" },
    outlineOffset: "2px",
  },
  tabCurrent: {
    backgroundColor: kl.card,
    color: kl.tx,
    boxShadow: "0 1px 0 var(--kl-bd-2), 0 4px 12px -6px rgba(0, 0, 0, 0.35)",
  },
  legal: {
    marginTop: "22px",
    textAlign: "center",
    color: kl.faint,
  },
});
