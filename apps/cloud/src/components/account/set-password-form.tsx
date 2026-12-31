import { useState } from "react";
import { useTranslations } from "@kaipu/i18n";

import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { FieldPair } from "@/components/ui/field-pair";
import { FormMessage } from "@/components/ui/form-message";
import { FormPanel } from "@/components/ui/form-panel";
import { client } from "@/lib/api-client";
import { statusOf } from "@/lib/api-error";

const PASSWORD_MIN = 8;

/** A Google-only user adds a password, so the desktop app can sign them in. The session stays. */
export function SetPasswordForm({ onSaved }: { onSaved: () => Promise<void> }) {
  const t = useTranslations("account");
  const [values, setValues] = useState({ newPassword: "", confirmPassword: "" });
  const [errors, setErrors] = useState<
    Partial<Record<"newPassword" | "confirmPassword" | "form", string>>
  >({});
  const [pending, setPending] = useState(false);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const next: typeof errors = {};
    if (values.newPassword.length < PASSWORD_MIN) next.newPassword = t("passwordTooShort");
    if (values.confirmPassword !== values.newPassword) next.confirmPassword = t("passwordMismatch");
    setErrors(next);
    if (Object.keys(next).length > 0) return;

    setPending(true);
    try {
      await client.me.setPassword({ newPassword: values.newPassword });
      setValues({ newPassword: "", confirmPassword: "" });
      await onSaved();
    } catch (err) {
      setErrors({ form: statusOf(err) === 409 ? t("setPasswordExists") : t("setPasswordFailed") });
    } finally {
      setPending(false);
    }
  }

  const field = (id: "newPassword" | "confirmPassword", label: string) => (
    <Field
      id={`set-${id}`}
      label={label}
      type="password"
      autoComplete="new-password"
      value={values[id]}
      onChange={(e) => setValues((v) => ({ ...v, [id]: e.target.value }))}
      error={errors[id]}
    />
  );

  return (
    <FormPanel title={t("setPasswordTitle")} intro={t("setPasswordIntro")}>
      <form onSubmit={(e) => void submit(e)} noValidate>
        <FieldPair>
          {field("newPassword", t("newPassword"))}
          {field("confirmPassword", t("confirmPassword"))}
        </FieldPair>
        {errors.form && <FormMessage tone="error">{errors.form}</FormMessage>}
        <Button type="submit" variant="pink" size="sm" disabled={pending}>
          {pending ? t("setPasswordSaving") : t("setPasswordSubmit")}
        </Button>
      </form>
    </FormPanel>
  );
}
