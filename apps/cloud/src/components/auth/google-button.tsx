import { useEffect, useState } from "react";
import * as stylex from "@stylexjs/stylex";
import { useTranslations } from "@kaipu/i18n";

import { authClient } from "@/lib/auth-client";
import {
  authTabHrefs,
  desktopApiQuery,
  desktopDonePath,
  type DesktopAuthQuery,
} from "@/lib/desktop-auth";
import { googleStartErrorKey } from "@/lib/google-auth";
import { resolvePostSignInPath } from "@/lib/post-sign-in";
import { safeRedirectPath } from "@/lib/safe-redirect";
import { bp, kl } from "./auth.stylex";
import { FieldError } from "./auth-ui";

/** Google's multicolour "G", per its sign-in branding guidelines (not recoloured, not cropped). */
export function GoogleMark() {
  return (
    <svg aria-hidden="true" width="19" height="19" viewBox="0 0 48 48" focusable="false">
      <path
        fill="#EA4335"
        d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
      />
      <path
        fill="#4285F4"
        d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
      />
      <path
        fill="#FBBC05"
        d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
      />
      <path
        fill="#34A853"
        d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
      />
    </svg>
  );
}

export interface GoogleButtonProps {
  mode: "sign-in" | "sign-up";
  /** The same `redirect` the email form honours; validated again by resolvePostSignInPath. */
  redirectTo?: string;
  /**
   * Desktop sign-in (NIW2-471): the app's query goes with the request, so the electron plugin keeps
   * it across the Google round trip and mints the code on the callback, and both outcomes return
   * to the desktop pages instead of the web ones.
   */
  desktop?: DesktopAuthQuery;
}

/**
 * The big "Continue with Google" button that opens every sign-in and sign-up form on a server
 * that offers Google. An error starting the flow is shown as a friendly message. While the
 * browser leaves for Google it reads "Waiting for Google…" and cannot be pressed twice.
 */
export function GoogleButton({ mode, redirectTo, desktop }: GoogleButtonProps) {
  const t = useTranslations("auth");
  const [redirecting, setRedirecting] = useState(false);
  const [errorKey, setErrorKey] = useState<
    ReturnType<typeof googleStartErrorKey> | "errorNetwork" | null
  >(null);

  // Back from Google can restore this page from the back/forward cache, state and all.
  useEffect(() => {
    const restore = (event: PageTransitionEvent) => {
      if (event.persisted) setRedirecting(false);
    };
    window.addEventListener("pageshow", restore);
    return () => window.removeEventListener("pageshow", restore);
  }, []);

  async function start() {
    setRedirecting(true);
    setErrorKey(null);
    const destination = desktop
      ? desktopDonePath(desktop)
      : resolvePostSignInPath({ redirect: redirectTo });
    // A failure comes back to the same tab, still knowing where the visitor was heading.
    const tabs = authTabHrefs({ redirect: safeRedirectPath(redirectTo), desktop });
    const result = await authClient.signIn
      .social({
        provider: "google",
        callbackURL: destination,
        newUserCallbackURL: destination,
        // Better Auth appends `?error=<code>` (`&error=` after the desktop query); both pages map
        // it to copy.
        errorCallbackURL: mode === "sign-up" ? tabs.signUp : tabs.signIn,
        fetchOptions: desktop ? { query: desktopApiQuery(desktop) } : undefined,
      })
      .catch(() => null);
    // On success the browser is already navigating to Google; only a failure comes back here.
    if (result === null) {
      setRedirecting(false);
      setErrorKey("errorNetwork");
    } else if (result?.error) {
      setRedirecting(false);
      setErrorKey(googleStartErrorKey(result.error));
    }
  }

  const label = redirecting
    ? t("googleRedirecting")
    : mode === "sign-up"
      ? t("signUpWithGoogle")
      : t("continueWithGoogle");

  return (
    <>
      <button
        type="button"
        disabled={redirecting}
        aria-busy={redirecting || undefined}
        onClick={() => void start()}
        {...stylex.props(s.button)}
      >
        {redirecting ? <span aria-hidden {...stylex.props(s.spinner)} /> : <GoogleMark />}
        {label}
        {redirecting ? null : (
          <span aria-hidden {...stylex.props(s.tag)}>
            {t("recommended")}
          </span>
        )}
      </button>
      <div aria-live="polite">{errorKey ? <FieldError>{t(errorKey)}</FieldError> : null}</div>
    </>
  );
}

const spin = stylex.keyframes({ to: { transform: "rotate(360deg)" } });

const s = stylex.create({
  button: {
    position: "relative",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    gap: "11px",
    width: "100%",
    height: "54px",
    borderStyle: "none",
    borderRadius: "12px",
    // The design inverts the page: light button on dark, dark button on light.
    backgroundColor: kl.tx,
    color: kl.bg,
    fontFamily: "inherit",
    fontSize: "16px",
    fontWeight: 600,
    cursor: { default: "pointer", ":disabled": "progress" },
    boxShadow: "0 14px 30px -16px rgba(0, 0, 0, 0.7)",
    outline: { default: "none", ":focus-visible": "2px solid #f6055c" },
    outlineOffset: "2px",
    opacity: { default: 1, ":hover": 0.94 },
  },
  tag: {
    position: "absolute",
    right: "14px",
    display: { default: "inline", [bp.mobile]: "none" },
    fontFamily: kl.fontMono,
    fontSize: "9.5px",
    letterSpacing: "0.1em",
    textTransform: "uppercase",
    opacity: 0.55,
  },
  spinner: {
    width: "18px",
    height: "18px",
    boxSizing: "border-box",
    borderWidth: "2px",
    borderStyle: "solid",
    borderColor: "currentColor",
    borderTopColor: "transparent",
    borderRadius: "50%",
    animationName: spin,
    animationDuration: "0.7s",
    animationTimingFunction: "linear",
    animationIterationCount: "infinite",
  },
});
