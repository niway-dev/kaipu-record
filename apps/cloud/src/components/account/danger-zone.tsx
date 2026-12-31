import { useState } from "react";
import { useFormatter, useTranslations } from "@kaipu/i18n";
import * as stylex from "@stylexjs/stylex";
import { Check, Trash2 } from "lucide-react";

import { tone } from "../app/app.stylex";
import { kl } from "../auth/auth.stylex";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Notice } from "@/components/ui/notice";
import { client } from "@/lib/api-client";
import { dataOf } from "@/lib/api-error";
import { authClient } from "@/lib/auth-client";

const SIGN_IN_AGAIN = "/auth/login?redirect=%2Faccount";

type Failure = "wrong-password" | "session-not-fresh" | "failed";

/** The sign-in page sends a signed-in visitor straight back, so the old session has to end first. */
async function signInAgain(event: React.MouseEvent) {
  event.preventDefault();
  await authClient.signOut().catch(() => undefined);
  window.location.assign(SIGN_IN_AGAIN);
}

const isNotFresh = (error: unknown): boolean =>
  (error as { data?: { kind?: unknown } } | null)?.data?.kind === "session-not-fresh";

/**
 * Asks for the account to be deleted. The request signs the account out everywhere, this browser
 * included, so restoring happens after signing in again (`DeletionGate`).
 */
export function DangerZone({ email, hasPassword }: { email: string; hasPassword: boolean }) {
  const t = useTranslations("account");
  const format = useFormatter();
  const [scheduledAt, setScheduledAt] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [typedEmail, setTypedEmail] = useState("");
  const [password, setPassword] = useState("");
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);

  const canConfirm = typedEmail === email && (!hasPassword || password.length > 0) && !pending;

  const close = () => {
    setOpen(false);
    setTypedEmail("");
    setPassword("");
    setFailure(null);
  };

  async function request(): Promise<Failure | null> {
    // The route asks only for a recent sign-in, so the password is proved by signing in with it.
    if (hasPassword) {
      const { error } = await authClient.signIn.email({ email, password });
      if (error) return error.status === 401 ? "wrong-password" : "failed";
    }
    try {
      const status = dataOf(await client.account.requestDeletion());
      if (status.status !== "scheduled") return "failed";
      setScheduledAt(status.scheduledAt);
    } catch (error) {
      return isNotFresh(error) ? "session-not-fresh" : "failed";
    }
    // The session is already gone on the server; this drops its cookie.
    await authClient.signOut().catch(() => undefined);
    return null;
  }

  async function confirm(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canConfirm) return;
    setPending(true);
    setFailure(null);
    const result = await request().catch((): Failure => "failed");
    setPending(false);
    if (result) setFailure(result);
    else close();
  }

  if (scheduledAt) {
    return (
      <Notice
        tone="danger"
        icon={<Trash2 size={18} />}
        title={t("deleteScheduled", {
          date: format.dateTime(new Date(scheduledAt), { dateStyle: "long" }),
        })}
        detail={t("deleteSignedOut")}
        actions={
          <a href={SIGN_IN_AGAIN} {...stylex.props(s.link)}>
            {t("deleteSignInAgain")}
          </a>
        }
      />
    );
  }

  return (
    <Card title={t("dangerTitle")} danger>
      <div {...stylex.props(s.row)}>
        <p {...stylex.props(s.description)}>{t("dangerDescription")}</p>
        <Button variant="dangerOutline" onClick={() => setOpen(true)}>
          {t("deleteAccount")}
        </Button>
      </div>

      <Dialog open={open} title={t("deleteDialogTitle")} onClose={close}>
        <form onSubmit={(e) => void confirm(e)} noValidate>
          <p {...stylex.props(s.intro)}>{t("deleteDialogIntro")}</p>
          <ul {...stylex.props(s.list)}>
            <li>{t("deletesProfile")}</li>
            <li>{t("deletesCloud")}</li>
            <li>{t("deletesSignIn")}</li>
          </ul>
          <p {...stylex.props(s.kept)}>
            <Check size={15} strokeWidth={2.4} aria-hidden {...stylex.props(s.keptIcon)} />
            {t("deleteLocalKept")}
          </p>
          <p {...stylex.props(s.grace)}>{t("deleteGrace")}</p>

          <Field
            id="delete-email"
            label={t("deleteTypeEmail", { email })}
            value={typedEmail}
            onChange={(e) => setTypedEmail(e.target.value)}
            autoComplete="off"
            placeholder={t("deleteEmailLabel")}
          />
          {hasPassword && (
            <Field
              id="delete-password"
              label={t("deletePasswordLabel")}
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="current-password"
              error={failure === "wrong-password" ? t("deleteWrongPassword") : null}
            />
          )}

          {failure === "session-not-fresh" && (
            <p role="alert" {...stylex.props(s.error)}>
              {t("deleteNotFresh")}{" "}
              <a
                href={SIGN_IN_AGAIN}
                onClick={(e) => void signInAgain(e)}
                {...stylex.props(s.errorLink)}
              >
                {t("deleteSignInAgain")}
              </a>
            </p>
          )}
          {failure === "failed" && (
            <p role="alert" {...stylex.props(s.error)}>
              {t("deleteFailed")}
            </p>
          )}

          <div {...stylex.props(s.actions)}>
            <Button onClick={close}>{t("cancel")}</Button>
            <Button type="submit" variant="danger" disabled={!canConfirm}>
              {pending ? t("deleteWorking") : t("deleteConfirm")}
            </Button>
          </div>
        </form>
      </Dialog>
    </Card>
  );
}

const s = stylex.create({
  row: { display: "flex", flexWrap: "wrap", alignItems: "center", gap: "16px" },
  description: {
    flex: "1",
    minWidth: "220px",
    margin: 0,
    fontSize: "14px",
    lineHeight: 1.5,
    color: kl.dim,
  },
  link: { color: kl.pinkTx, fontWeight: 600, fontSize: "13.5px" },
  intro: { margin: 0, marginTop: "12px", fontSize: "14px", color: kl.dim },
  list: { margin: 0, marginTop: "6px", paddingLeft: "20px", fontSize: "14px", lineHeight: 1.6 },
  kept: {
    display: "flex",
    alignItems: "center",
    gap: "8px",
    margin: 0,
    marginTop: "10px",
    fontSize: "13.5px",
    color: kl.dim,
  },
  keptIcon: { flexShrink: 0, color: tone.green },
  grace: {
    margin: 0,
    marginTop: "8px",
    marginBottom: "16px",
    fontSize: "13px",
    lineHeight: 1.5,
    color: kl.faint,
  },
  error: { margin: 0, marginBottom: "12px", fontSize: "13px", lineHeight: 1.45, color: tone.red },
  errorLink: { color: tone.red, textDecoration: "underline" },
  actions: {
    display: "flex",
    flexWrap: "wrap",
    justifyContent: "flex-end",
    gap: "8px",
    marginTop: "20px",
  },
});
