import { useEffect, useState } from "react";
import * as stylex from "@stylexjs/stylex";
import { useTranslations } from "@kaipu/i18n";

// Relative on purpose: the StyleX compiler resolves `.stylex` imports itself and knows no `@/`.
import { kl } from "../auth/auth.stylex";
import {
  AccountChip,
  GhostButton,
  HeroBody,
  HeroHeader,
  InfoPanel,
  PrimaryLink,
  Strong,
} from "@/components/auth/auth-ui";
import { loopbackCallbackUrl, type DesktopAuthQuery } from "@/lib/desktop-auth";
import { desktopAuthClient } from "@/lib/desktop-auth-client";
import type { AuthSession } from "@/lib/types";
import { DESKTOP_AUTH_CLIENT_ID, DESKTOP_AUTH_COOKIE_PREFIX } from "@kaipu/domain/constants";

/** How often and how long to look for the code cookie (the plugin's own defaults). */
export const CODE_POLL_INTERVAL_MS = 100;
export const CODE_WAIT_MS = 10_000;

/** The readable cookie the electron plugin leaves after a sign-in. */
const CODE_COOKIE = `${DESKTOP_AUTH_COOKIE_PREFIX}.${DESKTOP_AUTH_CLIENT_ID}`;

type Phase = { kind: "waiting" } | { kind: "ready"; code: string } | { kind: "no-code" };

/**
 * `/auth/desktop/done`, where every desktop sign-in lands. The sign-in left a readable
 * `better-auth.kaipu-desktop` cookie; this page reads it, deletes it, removes the query from the
 * address bar and offers a link to the app at `http://127.0.0.1:<port>/callback`. Scheme, host
 * and path are constants; the port is the only part taken from the URL, and it is checked.
 *
 * The link opens in a new tab, so this page and the code survive when no app is listening. It has
 * to be a navigation the visitor starts: browsers block `fetch`, images and iframes from an https
 * page to this computer (Safari) or ask for a permission first (Chrome), and block a tab opened
 * without a click.
 *
 * The same value is always on screen to paste, and it is all an app that sent no port gets. That
 * value — base64url JSON of `{ identifier, state }` — is what the desktop's
 * `authenticate({ token })` decodes.
 *
 * `checkEmail` is set after an email sign-up on a server that sends email. It never holds the
 * return to the app back.
 */
export function DesktopDonePage({
  query,
  session,
  checkEmail,
}: {
  query: DesktopAuthQuery | null;
  session?: AuthSession | null;
  checkEmail?: boolean;
}) {
  const t = useTranslations("desktopAuth");
  const tAuth = useTranslations("auth");
  // Kept from the first render: removing the query from the URL clears both props.
  const [request] = useState(query);
  const [sentCheck] = useState(checkEmail);
  const [phase, setPhase] = useState<Phase>({ kind: "waiting" });

  useEffect(() => {
    if (!request) return;
    const started = Date.now();
    const poll = setInterval(() => {
      const code = desktopAuthClient.electron.getAuthorizationCode();
      if (code) {
        clearInterval(poll);
        document.cookie = `${CODE_COOKIE}=; expires=Thu, 01 Jan 1970 00:00:00 UTC; path=/`;
        setPhase({ kind: "ready", code });
        window.history.replaceState(window.history.state, "", window.location.pathname);
      } else if (Date.now() - started >= CODE_WAIT_MS) {
        clearInterval(poll);
        setPhase({ kind: "no-code" });
      }
    }, CODE_POLL_INTERVAL_MS);
    return () => clearInterval(poll);
  }, [request]);

  if (!request) {
    return (
      <HeroHeader use="product" title={t("invalidTitle")}>
        <HeroBody>{t("invalidBody")}</HeroBody>
      </HeroHeader>
    );
  }

  if (phase.kind === "no-code") {
    return (
      <HeroHeader use="product" title={t("noCodeTitle")}>
        <HeroBody>{t("noCodeBody")}</HeroBody>
      </HeroHeader>
    );
  }

  if (phase.kind === "waiting") {
    return (
      <div aria-live="polite">
        <HeroHeader use="done" size={92} title={t("returningTitle")} />
      </div>
    );
  }

  const email = session?.user.email;
  return (
    <div>
      <HeroHeader use="done" size={92} float title={t("doneTitle")}>
        {email ? <AccountChip name={session?.user.name} email={email} /> : null}
        {sentCheck ? (
          <InfoPanel>
            <Strong>{tAuth("checkEmailTitle")}</Strong>{" "}
            {email
              ? tAuth.rich("checkEmailBody", { email, b: (chunks) => <Strong>{chunks}</Strong> })
              : tAuth("checkEmailLater")}
          </InfoPanel>
        ) : null}
        {request.port ? (
          <>
            <HeroBody>{t("loopbackBody")}</HeroBody>
            <PrimaryLink
              href={loopbackCallbackUrl(request.port, phase.code, request.state)}
              target="_blank"
              rel="noopener noreferrer"
              large
            >
              {t("openKaipu")}
            </PrimaryLink>
          </>
        ) : null}
      </HeroHeader>
      <PasteCode code={phase.code} title={request.port ? t("pasteTitle") : t("codeOnlyTitle")} />
    </div>
  );
}

/** Copy the value, or select it by hand. */
function PasteCode({ code, title }: { code: string; title: string }) {
  const t = useTranslations("desktopAuth");
  const [copy, setCopy] = useState<"idle" | "copied" | "failed">("idle");

  async function copyCode() {
    try {
      await navigator.clipboard.writeText(code);
      setCopy("copied");
    } catch {
      setCopy("failed");
    }
  }

  return (
    <section aria-labelledby="desktop-paste-title" {...stylex.props(s.paste)}>
      <h2 id="desktop-paste-title" {...stylex.props(s.pasteTitle)}>
        {title}
      </h2>
      <GhostButton onClick={() => void copyCode()}>{t("copyCode")}</GhostButton>
      <label htmlFor="desktop-sign-in-code" {...stylex.props(s.label)}>
        {t("codeLabel")}
      </label>
      <textarea
        id="desktop-sign-in-code"
        readOnly
        rows={3}
        value={code}
        onFocus={(e) => e.currentTarget.select()}
        {...stylex.props(s.code)}
      />
      <p {...stylex.props(s.text)}>{t("codeNote")}</p>
      <p aria-live="polite" {...stylex.props(s.status)}>
        {copy === "copied" ? t("copied") : copy === "failed" ? t("copyFailed") : ""}
      </p>
    </section>
  );
}

const s = stylex.create({
  paste: {
    marginTop: "28px",
    paddingTop: "20px",
    borderTopWidth: "1px",
    borderTopStyle: "solid",
    borderTopColor: kl.bd,
  },
  pasteTitle: {
    margin: "0 0 12px",
    fontSize: "14px",
    fontWeight: 600,
    color: kl.tx,
  },
  text: { margin: "6px 0 12px", fontSize: "12.5px", lineHeight: 1.5, color: kl.faint },
  label: {
    display: "block",
    marginTop: "14px",
    fontSize: "12.5px",
    fontWeight: 600,
    color: kl.dim,
  },
  code: {
    boxSizing: "border-box",
    width: "100%",
    marginTop: "6px",
    padding: "8px",
    resize: "none",
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: kl.bd2,
    borderRadius: "8px",
    backgroundColor: kl.card,
    color: kl.dim,
    fontFamily: kl.fontMono,
    fontSize: "11px",
    wordBreak: "break-all",
  },
  status: { margin: 0, minHeight: "1.2em", fontSize: "12.5px", color: kl.dim },
});
