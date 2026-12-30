import { useState, type ReactNode } from "react";
import { useTranslations } from "@kaipu/i18n";

import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { FieldPair } from "@/components/ui/field-pair";
import { FormMessage } from "@/components/ui/form-message";
import { FormPanel } from "@/components/ui/form-panel";
import { authClient } from "@/lib/auth-client";

const PASSWORD_MIN = 8;

type FieldErrors = Partial<
  Record<"currentPassword" | "newPassword" | "confirmPassword" | "form", string>
>;

export function ChangePasswordForm() {
  const t = useTranslations("account");
  const [values, setValues] = useState({
    currentPassword: "",
    newPassword: "",
    confirmPassword: "",
  });
  const [errors, setErrors] = useState<FieldErrors>({});
  const [pending, setPending] = useState(false);
  const [done, setDone] = useState(false);

  const set = (key: keyof typeof values) => (e: React.ChangeEvent<HTMLInputElement>) => {
    setValues((v) => ({ ...v, [key]: e.target.value }));
    setDone(false);
  };

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const next: FieldErrors = {};
    if (!values.currentPassword) next.currentPassword = t("passwordRequired");
    if (values.newPassword.length < PASSWORD_MIN) next.newPassword = t("passwordTooShort");
    if (values.confirmPassword !== values.newPassword) next.confirmPassword = t("passwordMismatch");
    setErrors(next);
    if (Object.keys(next).length > 0) return;

    setPending(true);
    // Other sessions are revoked with no checkbox, as the password reset flow does.
    const result = await authClient
      .changePassword({
        currentPassword: values.currentPassword,
        newPassword: values.newPassword,
        revokeOtherSessions: true,
      })
      .catch(() => null);
    setPending(false);
    if (!result || result.error) {
      setErrors(
        result?.error.code === "INVALID_PASSWORD"
          ? { currentPassword: t("wrongCurrentPassword") }
          : { form: t("changePasswordFailed") },
      );
      return;
    }
    setValues({ currentPassword: "", newPassword: "", confirmPassword: "" });
    setDone(true);
  }

  const field = (id: keyof typeof values, label: string, autoComplete: string): ReactNode => (
    <Field
      id={`account-${id}`}
      label={label}
      type="password"
      value={values[id]}
      onChange={set(id)}
      autoComplete={autoComplete}
      error={errors[id]}
    />
  );

  return (
    <FormPanel title={t("changePassword")} intro={t("otherSessionsNote")}>
      <form onSubmit={(e) => void submit(e)} noValidate>
        {field("currentPassword", t("currentPassword"), "current-password")}
        <FieldPair>
          {field("newPassword", t("newPassword"), "new-password")}
          {field("confirmPassword", t("confirmPassword"), "new-password")}
        </FieldPair>
        {errors.form && <FormMessage tone="error">{errors.form}</FormMessage>}
        {done && <FormMessage tone="ok">{t("passwordChanged")}</FormMessage>}
        <Button type="submit" variant="pink" size="sm" disabled={pending}>
          {pending ? t("changePasswordSaving") : t("changePasswordSubmit")}
        </Button>
      </form>
    </FormPanel>
  );
}
