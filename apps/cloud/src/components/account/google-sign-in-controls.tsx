import { useEffect, useState } from "react";
import * as stylex from "@stylexjs/stylex";
import { useQueryClient } from "@tanstack/react-query";
import { Info } from "lucide-react";
import { useTranslations } from "@kaipu/i18n";

import { useDiscovery } from "@/components/app/discovery-context";
import { kl } from "../auth/auth.stylex";
import { GoogleMark } from "@/components/auth/google-button";
import { Button } from "@/components/ui/button";
import { FormMessage } from "@/components/ui/form-message";
import { accountKeys, hasPassword, useLinkedAccounts } from "@/hooks/use-account";
import { authClient } from "@/lib/auth-client";
import { googleStartErrorKey } from "@/lib/google-auth";

import { SetPasswordForm } from "./set-password-form";

const ACCOUNT_PATH = "/account";

/**
 * Google rows of "Sign-in methods": connect (linkSocial), disconnect (never the last method; the
 * API refuses it too) and "Set a password" for Google-only accounts. Rendered in
 * SignInMethodsSection's `googleControls` slot; shares its accounts query. A server that does not
 * offer Google shows neither button.
 */
export function GoogleSignInControls() {
  const t = useTranslations("account");
  const tAuth = useTranslations("auth");
  const queryClient = useQueryClient();
  const offersGoogle = useDiscovery().authMethods.google;
  const accounts = useLinkedAccounts();
  const [busy, setBusy] = useState<"connect" | "disconnect" | null>(null);
  const [message, setMessage] = useState<{ tone: "status" | "alert"; text: string } | null>(null);

  // Back from Google can restore this page from the back/forward cache, state and all.
  useEffect(() => {
    const restore = (event: PageTransitionEvent) => {
      if (event.persisted) setBusy(null);
    };
    window.addEventListener("pageshow", restore);
    return () => window.removeEventListener("pageshow", restore);
  }, []);

  if (!accounts.data) return null;
  const googleAccount = accounts.data.find((a) => a.providerId === "google");
  const hasGoogle = googleAccount !== undefined;
  const withPassword = hasPassword(accounts.data);
  const refresh = () => queryClient.invalidateQueries({ queryKey: accountKeys.linked() });

  async function connect() {
    setBusy("connect");
    setMessage(null);
    const result = await authClient
      .linkSocial({
        provider: "google",
        callbackURL: ACCOUNT_PATH,
        // Better Auth appends `?error=<code>`; the account route shows it.
        errorCallbackURL: ACCOUNT_PATH,
      })
      .catch(() => null);
    // On success the browser is on its way to Google.
    if (result === null) {
      setBusy(null);
      setMessage({ tone: "alert", text: tAuth("errorNetwork") });
    } else if (result?.error) {
      setBusy(null);
      setMessage({
        tone: "alert",
        text: tAuth(
          result.error.code === "PROVIDER_NOT_FOUND"
            ? googleStartErrorKey(result.error)
            : "oauthErrorUnableToLink",
        ),
      });
    }
  }

  async function disconnect() {
    if (!googleAccount) return;
    setBusy("disconnect");
    setMessage(null);
    // Better Auth 1.7 selects the row by its own account id (from listAccounts), not provider.
    const result = await authClient
      .unlinkAccount({ accountId: googleAccount.id })
      .catch(() => null);
    setBusy(null);
    if (!result) {
      setMessage({ tone: "alert", text: t("googleDisconnectFailed") });
      return;
    }
    if (result.error) {
      // FAILED_TO_UNLINK_LAST_ACCOUNT: the server's FR9 refusal. 403 is SESSION_NOT_FRESH:
      // unlinking needs a session younger than `freshAge` (one day, from sign-in).
      const text =
        result.error.code === "FAILED_TO_UNLINK_LAST_ACCOUNT"
          ? t("googleLastMethod")
          : result.error.status === 403
            ? t("googleNotFresh")
            : t("googleDisconnectFailed");
      setMessage({ tone: "alert", text });
      return;
    }
    setMessage({ tone: "status", text: t("googleDisconnected") });
    await refresh();
  }

  return (
    <>
      {!withPassword && (
        <SetPasswordForm
          onSaved={async () => {
            // The list refresh swaps this form for "Change password"; the message stays here.
            setMessage({ tone: "status", text: t("setPasswordDone") });
            await refresh();
          }}
        />
      )}
      {offersGoogle && (
        <div {...stylex.props(s.google)}>
          {hasGoogle ? (
            <>
              <Button
                size="sm"
                icon={<GoogleMark />}
                // FR9: never the last method. The server refuses it as well.
                disabled={!withPassword || busy !== null}
                onClick={() => void disconnect()}
              >
                {busy === "disconnect" ? t("googleDisconnecting") : t("googleDisconnect")}
              </Button>
              {!withPassword && (
                <p {...stylex.props(s.hint)}>
                  <Info size={13} aria-hidden {...stylex.props(s.hintIcon)} />
                  {t("googleLastMethod")}
                </p>
              )}
            </>
          ) : (
            <Button
              variant="google"
              icon={<GoogleMark />}
              disabled={busy !== null}
              onClick={() => void connect()}
            >
              {busy === "connect" ? t("googleConnecting") : t("googleConnect")}
            </Button>
          )}
        </div>
      )}
      {message && (
        <div {...stylex.props(s.message)}>
          <FormMessage tone={message.tone === "alert" ? "error" : "ok"}>{message.text}</FormMessage>
        </div>
      )}
    </>
  );
}

const s = stylex.create({
  google: { marginTop: "16px" },
  hint: {
    display: "flex",
    gap: "7px",
    margin: 0,
    marginTop: "8px",
    fontSize: "12.5px",
    lineHeight: 1.45,
    color: kl.faint,
  },
  hintIcon: { flexShrink: 0, marginTop: "2px" },
  message: { marginTop: "12px" },
});
