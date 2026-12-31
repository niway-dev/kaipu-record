import type { ReactNode } from "react";
import * as stylex from "@stylexjs/stylex";
import { KeyRound, Mail, TriangleAlert } from "lucide-react";
import { useFormatter, useTranslations } from "@kaipu/i18n";

import { kl } from "../auth/auth.stylex";
import { GoogleMark } from "@/components/auth/google-button";
import { Card } from "@/components/ui/card";
import { Notice } from "@/components/ui/notice";
import { hasPassword, useLinkedAccounts } from "@/hooks/use-account";

import { ChangePasswordForm } from "./change-password-form";

function MethodIcon({ providerId }: { providerId: string }) {
  if (providerId === "google") return <GoogleMark />;
  if (providerId === "credential") return <Mail size={16} aria-hidden />;
  return <KeyRound size={16} aria-hidden />;
}

export function SignInMethodsSection({
  googleControls,
}: {
  /** Connect / disconnect Google and "set a password". */
  googleControls?: ReactNode;
}) {
  const t = useTranslations("account");
  const format = useFormatter();
  const accounts = useLinkedAccounts();

  const label = (providerId: string): string => {
    if (providerId === "credential") return t("methodPassword");
    if (providerId === "google") return t("methodGoogle");
    return t("methodOther", { provider: providerId });
  };

  return (
    <Card title={t("signInTitle")}>
      {accounts.isPending && <p {...stylex.props(s.muted)}>{t("methodsLoading")}</p>}
      {accounts.isError && (
        <Notice
          tone="danger"
          role="alert"
          icon={<TriangleAlert size={18} />}
          title={t("methodsFailed")}
        />
      )}
      {accounts.data && (
        <ul {...stylex.props(s.list)}>
          {accounts.data.map((account) => (
            <li key={account.id} {...stylex.props(s.method)}>
              <span aria-hidden {...stylex.props(s.methodIcon)}>
                <MethodIcon providerId={account.providerId} />
              </span>
              <div {...stylex.props(s.methodText)}>
                <p {...stylex.props(s.methodTitle)}>{label(account.providerId)}</p>
                <p {...stylex.props(s.methodSub)}>
                  {t("linkedOn", {
                    date: format.dateTime(new Date(account.createdAt), { dateStyle: "medium" }),
                  })}
                </p>
              </div>
            </li>
          ))}
        </ul>
      )}
      {accounts.data && hasPassword(accounts.data) && <ChangePasswordForm />}
      {googleControls}
    </Card>
  );
}

const s = stylex.create({
  muted: { margin: 0, fontSize: "14px", color: kl.dim },
  list: { margin: 0, padding: 0, listStyle: "none" },
  method: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: "12px",
    paddingBlock: "13px",
    borderTopWidth: "1px",
    borderTopStyle: "solid",
    borderTopColor: kl.bd,
  },
  methodIcon: {
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
    width: "36px",
    height: "36px",
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: kl.bd,
    borderRadius: "10px",
    backgroundColor: kl.bg2,
    color: kl.dim,
  },
  methodText: { flex: "1", minWidth: 0 },
  methodTitle: { margin: 0, fontSize: "14.5px", fontWeight: 600, color: kl.tx },
  methodSub: {
    margin: 0,
    marginTop: "3px",
    fontFamily: kl.fontMono,
    fontSize: "11.5px",
    color: kl.faint,
  },
});
