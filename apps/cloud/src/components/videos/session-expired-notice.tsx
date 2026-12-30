import { Lock } from "lucide-react";
import { useTranslations } from "@kaipu/i18n";

import { buttonProps } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";

/** The API answered 401: sign in again and come back to `returnTo`. */
export function SessionExpiredNotice({ returnTo }: { returnTo: string }) {
  const t = useTranslations("videos");
  const ts = useTranslations("storageCloud");
  return (
    <Notice
      icon={<Lock size={18} />}
      title={ts("expiredTitle")}
      detail={t("expiredDetail")}
      actions={
        <a
          href={`/auth/login?redirect=${encodeURIComponent(returnTo)}`}
          {...buttonProps({ variant: "pink", size: "sm" })}
        >
          {ts("signInAgain")}
        </a>
      }
    />
  );
}
