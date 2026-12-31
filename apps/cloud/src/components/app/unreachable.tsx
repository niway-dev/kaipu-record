import { useTranslations } from "@kaipu/i18n";

import { AuthShell } from "@/components/auth/auth-shell";
import { HeroBody, HeroHeader, PrimaryButton } from "@/components/auth/auth-ui";

/** Discovery failed: without it the app does not know what this server offers. */
export function Unreachable() {
  const t = useTranslations("auth");
  return (
    <AuthShell>
      <HeroHeader use="product" title={t("unreachableTitle")}>
        <HeroBody>{t("unreachableBody")}</HeroBody>
        <PrimaryButton large arrow={false} onClick={() => window.location.reload()}>
          {t("unreachableRetry")}
        </PrimaryButton>
      </HeroHeader>
    </AuthShell>
  );
}
