import React, { useEffect, useState } from "react";
import { ArrowLeft } from "lucide-react";
import { useLocation, useNavigate } from "react-router-dom";
import * as stylex from "@stylexjs/stylex";
import { planCopyValues } from "@kaipu/domain/constants";
import { useTranslations } from "@kaipu/i18n";
import { KaipuLogo } from "@kaipu/brand";
import { Button, Input } from "@kaipu/ui";
import { tokens } from "@kaipu/tokens/kaipu.stylex";
import type { AuthError, SignInOptions } from "@shared/types/auth";
import { useAuthStatus } from "@renderer/features/auth/use-auth-status";
import { serverContext } from "@renderer/features/servers/use-server";
import styles from "./auth-page.module.css";
import { uiArea } from "@renderer/lib/ui-area";

/** The shared Button takes StyleX styles, not a className (its classes are atomic). */
const sx = stylex.create({
  full: {
    width: "100%",
  },
  gapTop: {
    marginTop: tokens.spaceXs,
  },
});

/** Public website that hosts the legal documents. */
const LEGAL_WEB_URL = (import.meta.env.VITE_PUBLIC_WEB_URL ?? "https://kaipu.app").replace(
  /\/$/,
  "",
);

/** Where the user is sent back to (Back, or a successful sign-in) when nothing sent them here. */
const DEFAULT_RETURN_TO = "/settings";

/** Navigation state the Settings / Cloud "Sign in" buttons attach. */
export interface AuthPageLocationState {
  from?: string;
}

/** What to offer before the server has answered, and when it cannot be asked. */
const BOTH_WAYS: SignInOptions = { google: true, emailPassword: true, forgotPasswordUrl: null };

/** Exhaustive on purpose — no `default` branch, so adding an AuthError kind without adding its
 *  copy here is a compile error rather than a silent fallback to the generic message. */
function errorCopyKey(
  err: AuthError,
):
  | "errorStateMismatch"
  | "errorInvalidCode"
  | "tooManyAttempts"
  | "wrongCredentials"
  | "signUpInviteOnly"
  | "passwordMin"
  | "invalidEmail"
  | "errorAccountExists"
  | "errorServer"
  | "errorNotConfigured"
  | "errorNetwork"
  | "errorUnknown" {
  switch (err.kind) {
    case "state-mismatch":
      return "errorStateMismatch";
    case "invalid-code":
      return "errorInvalidCode";
    case "throttled":
      return "tooManyAttempts";
    case "invalid-credentials":
      return "wrongCredentials";
    case "signup-not-allowed":
      return "signUpInviteOnly";
    case "password-too-short":
      return "passwordMin";
    case "invalid-email":
      return "invalidEmail";
    case "account-exists":
      return "errorAccountExists";
    case "server":
      return "errorServer";
    case "not-configured":
      return "errorNotConfigured";
    case "network":
      return "errorNetwork";
    case "unknown":
      return "errorUnknown";
  }
}

/**
 * Full-window sign-in screen (no sidebar — it's a sibling of AppShell, see app/router.tsx).
 *
 * Two ways in, both on any server. "Continue with Google" opens the server's web page in the
 * system browser, which sends a code back to the listener on this computer; where it cannot, the
 * code the page shows is pasted here. Email and password are typed here and sent by the main
 * process.
 *
 * Leaves the page as soon as the status is `signed-in` — whichever way it happened, or because
 * the user was already signed in when they landed here — to the route that sent them
 * (`location.state.from`), or Settings by default.
 */
export function AuthPage(): React.JSX.Element {
  const t = useTranslations("auth");
  const legal = useTranslations("legal");
  const servers = useTranslations("servers");
  const navigate = useNavigate();
  const location = useLocation();
  const from = (location.state as AuthPageLocationState | null)?.from ?? DEFAULT_RETURN_TO;
  const {
    status,
    pending,
    error,
    phase,
    submittingCode,
    submittingEmail,
    startBrowserSignIn,
    cancelBrowserSignIn,
    submitCode,
    signInWithEmail,
    clearError,
  } = useAuthStatus();
  const [intent, setIntent] = useState<"sign-in" | "sign-up">("sign-in");
  const [options, setOptions] = useState<SignInOptions>(BOTH_WAYS);
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");

  useEffect(() => {
    if (status.kind === "signed-in") navigate(from, { replace: true });
  }, [status.kind, from, navigate]);

  useEffect(() => {
    // Never rejects in main; if the call itself fails, both ways stay offered.
    void window.electronAPI
      .getSignInOptions()
      .then(setOptions)
      .catch(() => {});
  }, []);

  const openBrowser = (): void => {
    setPassword("");
    void startBrowserSignIn(intent);
  };

  const submitEmail = async (): Promise<void> => {
    const signedIn = await signInWithEmail(
      intent === "sign-up" ? { intent, name, email, password } : { intent, email, password },
    );
    if (signedIn) setPassword("");
  };

  const switchIntent = (): void => {
    const next = intent === "sign-in" ? "sign-up" : "sign-in";
    setIntent(next);
    clearError();
    // Without the form here, the other account screen is the browser's.
    if (!options.emailPassword) void startBrowserSignIn(next);
  };

  const waiting = phase === "waiting";
  const creating = intent === "sign-up";
  const server = serverContext();
  // Cloud plans and terms are Kaipu Cloud's; another server has its own.
  const kaipuCloud = server.kind === "kaipu-cloud";
  const busy = pending || submittingEmail;
  const incomplete = !email.trim() || !password || (creating && !name.trim());

  return (
    <div {...uiArea("signIn.page")} className={styles.page}>
      <div className={styles.top}>
        <button type="button" className={styles.back} onClick={() => navigate(from)}>
          <ArrowLeft size={17} strokeWidth={2} /> {t("back")}
        </button>
      </div>
      <div className={styles.stage}>
        <div {...uiArea("signIn.card")} className={styles.card}>
          <span className={styles.mark}>
            <KaipuLogo use="product" size={36} />
          </span>
          <h1 className={styles.title}>
            {t(waiting ? "waitingTitle" : creating ? "signUpHeading" : "browserTitle")}
          </h1>
          <p className={styles.subtitle}>
            {t(
              waiting
                ? "waitingSubtitle"
                : kaipuCloud
                  ? "accountOptional"
                  : "accountOptionalCustom",
            )}
          </p>
          <p {...uiArea("signIn.server")} className={styles.server}>
            {servers("signingInTo", { name: server.name })}{" "}
            <button
              type="button"
              className={styles.switchLink}
              onClick={() => navigate("/settings/app")}
            >
              {servers("change")}
            </button>
          </p>
          {kaipuCloud && (
            <p className={styles.cloudTerms}>
              <strong>{t("cloudPromotion", planCopyValues())}</strong> {t("cloudPromotionNote")}{" "}
              <a
                href={`${LEGAL_WEB_URL}/legal/cloud-terms`}
                target="_blank"
                rel="noopener noreferrer"
              >
                {legal("readTerms")}
              </a>
            </p>
          )}

          {error && (
            <p {...uiArea("signIn.error")} className={styles.error} role="alert">
              {t(errorCopyKey(error))}
            </p>
          )}

          {waiting ? (
            <div className={styles.actions}>
              <Button variant="outline" size="lg" style={sx.full} onClick={openBrowser}>
                {t("openBrowserAgain")}
              </Button>
              <form
                {...uiArea("signIn.codeForm")}
                className={styles.codeForm}
                onSubmit={(e) => {
                  e.preventDefault();
                  void submitCode(code);
                }}
              >
                <p className={styles.hint}>{t("pasteCodeHint")}</p>
                <Input
                  id="auth-code"
                  label={t("codeLabel")}
                  autoComplete="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                />
                <Button
                  type="submit"
                  size="lg"
                  style={sx.full}
                  disabled={submittingCode || !code.trim()}
                >
                  {t(submittingCode ? "submittingCode" : "submitCode")}
                </Button>
              </form>
              <Button
                variant="ghost"
                size="sm"
                style={sx.gapTop}
                onClick={() => {
                  setCode("");
                  void cancelBrowserSignIn();
                }}
              >
                {t("cancel")}
              </Button>
            </div>
          ) : (
            <div className={styles.actions}>
              {options.google && (
                <Button
                  variant={options.emailPassword ? "outline" : undefined}
                  size="lg"
                  style={sx.full}
                  disabled={busy}
                  onClick={openBrowser}
                >
                  {t("continueWithGoogle")}
                </Button>
              )}
              {options.google && options.emailPassword && (
                <p className={styles.divider}>{t("orDivider")}</p>
              )}
              {options.emailPassword && (
                <form
                  {...uiArea("signIn.emailForm")}
                  className={styles.codeForm}
                  noValidate
                  onSubmit={(e) => {
                    e.preventDefault();
                    void submitEmail();
                  }}
                >
                  {creating && (
                    <Input
                      id="auth-name"
                      label={t("name")}
                      autoComplete="name"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                    />
                  )}
                  <Input
                    id="auth-email"
                    type="email"
                    label={t("email")}
                    autoComplete="username"
                    autoCapitalize="off"
                    spellCheck={false}
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                  />
                  <Input
                    id="auth-password"
                    type="password"
                    label={t("password")}
                    autoComplete={creating ? "new-password" : "current-password"}
                    placeholder={creating ? t("passwordHint") : undefined}
                    maxLength={128}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                  />
                  {!creating && options.forgotPasswordUrl && (
                    <a
                      className={styles.forgot}
                      href={options.forgotPasswordUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      {t("forgotPasswordShort")}
                    </a>
                  )}
                  <Button type="submit" size="lg" style={sx.full} disabled={busy || incomplete}>
                    {t(submittingEmail ? "submitting" : creating ? "signUp" : "signIn")}
                  </Button>
                </form>
              )}
              <p className={styles.switch}>
                {t(creating ? "haveAccount" : "needAccount")}{" "}
                <button
                  type="button"
                  className={styles.switchLink}
                  disabled={busy}
                  onClick={switchIntent}
                >
                  {t(creating ? "signIn" : "signUp")}
                </button>
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
