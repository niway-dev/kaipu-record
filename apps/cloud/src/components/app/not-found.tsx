import { useTranslations } from "@kaipu/i18n";

import { HeroBody, HeroHeader, PrimaryLink } from "@/components/auth/auth-ui";

export function NotFound() {
  const t = useTranslations("auth");
  return (
    <HeroHeader use="product" title={t("notFoundTitle")}>
      <HeroBody>{t("notFoundBody")}</HeroBody>
      <PrimaryLink href="/" large>
        {t("notFoundHome")}
      </PrimaryLink>
    </HeroHeader>
  );
}
