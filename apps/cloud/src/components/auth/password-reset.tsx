import { useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";
import { useTranslations } from "@kaipu/i18n";

import { useDiscovery } from "@/components/app/discovery-context";
import { authClient } from "@/lib/auth-client";
import {
  AuthHeading,
  BackRow,
  AuthLead,
  ErrorBanner,
  HeroBody,
  HeroHeader,
  linkStyles,
  PasswordField,
  PrimaryButton,
  TextField,
} from "./auth-ui";
import { isEmail, MIN_PASSWORD } from "./validation";

function BackToSignIn() {
  const t = useTranslations("auth");
  return (
    <BackRow>
      <Link to="/auth/login" {...linkStyles.quiet()}>
        <ArrowLeft size={14} aria-hidden />
        {t("backToSignIn")}
      </Link>
    </BackRow>
  );
}

/** A server without email cannot send a reset link, so neither page offers one. */
function ResetUnavailable() {
  const t = useTranslations("auth");
  return (
    <div>
      <BackToSignIn />
      <HeroHeader use="permissions" title={t("resetUnavailableTitle")}>
        <HeroBody>{t("resetUnavailableBody")}</HeroBody>
      </HeroHeader>
    </div>
  );
}

/**
 * `/auth/forgot-password`, the design's "Reset your password". The answer is the same whether or
 * not the email has an account, so the page never says which.
 */
export function ForgotPassword() {
  const t = useTranslations("auth");
  const [email, setEmail] = useState("");
  const [error, setError] = useState<string | undefined>();
  const [sent, setSent] = useState(false);
  const [failure, setFailure] = useState<"tooManyAttempts" | "errorNetwork" | null>(null);
  const [pending, setPending] = useState(false);
  const { passwordReset } = useDiscovery().authMethods;

  if (!passwordReset) return <ResetUnavailable />;

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!isEmail(email)) {
      setError(t("invalidEmail"));
      return;
    }
    setError(undefined);
    setPending(true);
    setFailure(null);
    // Any answer reads as success — never reveal whether the account exists. A 429 is the
    // exception: it depends on the caller's address only, and no email was sent. No answer at all
    // says nothing about the account either, and nothing was sent.
    const result = await authClient
      .requestPasswordReset({ email: email.trim(), redirectTo: "/auth/reset-password" })
      .catch(() => null);
    setPending(false);
    if (!result) setFailure("errorNetwork");
    else if (result.error?.status === 429) setFailure("tooManyAttempts");
    else setSent(true);
  }

  if (sent) {
    return (
      <div>
        <BackToSignIn />
        <HeroHeader use="permissions" title={t("forgotSentTitle")}>
          <div aria-live="polite">
            <HeroBody>{t("forgotSent")}</HeroBody>
          </div>
        </HeroHeader>
      </div>
    );
  }

  return (
    <div>
      <BackToSignIn />
      <AuthHeading compact>{t("forgotTitle")}</AuthHeading>
      <AuthLead>{t("forgotBody")}</AuthLead>
      <form noValidate onSubmit={(e) => void submit(e)}>
        <TextField
          first
          label={t("email")}
          type="email"
          name="email"
          autoComplete="email"
          inputMode="email"
          placeholder={t("emailPlaceholder")}
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          error={error}
          autoFocus
        />
        {failure ? <ErrorBanner>{t(failure)}</ErrorBanner> : null}
        <PrimaryButton type="submit" disabled={pending}>
          {pending ? t("submitting") : t("forgotSubmit")}
        </PrimaryButton>
      </form>
    </div>
  );
}

/** `/auth/reset-password?token=…`, where the emailed link lands. */
export function ResetPassword({ token }: { token?: string }) {
  const t = useTranslations("auth");
  const navigate = useNavigate();
  const { passwordReset } = useDiscovery().authMethods;
  const [password, setPassword] = useState("");
  const [fieldError, setFieldError] = useState<string | undefined>();
  const [failure, setFailure] = useState<
    "invalidLink" | "tooManyAttempts" | "errorNetwork" | "errorUnknown" | null
  >(null);
  const [pending, setPending] = useState(false);

  if (!passwordReset) return <ResetUnavailable />;

  if (!token) {
    return (
      <div>
        <AuthHeading compact>{t("resetTitle")}</AuthHeading>
        <AuthLead>{t("resetMissingToken")}</AuthLead>
        <Link to="/auth/forgot-password" {...linkStyles.accent()}>
          {t("forgotTitle")}
        </Link>
      </div>
    );
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (password.length < MIN_PASSWORD) {
      setFieldError(t("passwordMin"));
      return;
    }
    setFieldError(undefined);
    setPending(true);
    setFailure(null);
    const result = await authClient
      .resetPassword({ newPassword: password, token: token! })
      .catch(() => null);
    setPending(false);
    if (!result) return setFailure("errorNetwork");
    if (result.error) {
      // Only a refusal says the link is bad: after a 429 or a server error it is still good.
      const { status } = result.error;
      if (status === 429) return setFailure("tooManyAttempts");
      return setFailure(status >= 500 ? "errorUnknown" : "invalidLink");
    }
    // Success: all sessions were revoked server-side; go sign in again, and say why there.
    void navigate({ to: "/auth/login", search: { reset: "1" } });
  }

  return (
    <div>
      <BackToSignIn />
      <AuthHeading compact>{t("resetTitle")}</AuthHeading>
      <AuthLead>{t("passwordHint")}</AuthLead>
      <form noValidate onSubmit={(e) => void submit(e)}>
        <PasswordField
          label={t("password")}
          name="password"
          autoComplete="new-password"
          placeholder={t("passwordPlaceholderSignUp")}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          error={fieldError}
          autoFocus
        />
        {failure === "invalidLink" ? (
          <ErrorBanner>
            {t("resetInvalid")}{" "}
            <Link to="/auth/forgot-password" {...linkStyles.accent()}>
              {t("forgotTitle")}
            </Link>
          </ErrorBanner>
        ) : failure ? (
          <ErrorBanner>{t(failure)}</ErrorBanner>
        ) : null}
        <PrimaryButton type="submit" disabled={pending}>
          {pending ? t("submitting") : t("resetSubmit")}
        </PrimaryButton>
      </form>
    </div>
  );
}
