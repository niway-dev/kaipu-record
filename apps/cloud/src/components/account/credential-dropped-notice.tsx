import { useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { KeyRound } from "lucide-react";
import { useTranslations } from "@kaipu/i18n";

import { buttonProps } from "@/components/ui/button";
import { quietLinkProps } from "@/components/ui/link-props";
import { Notice } from "@/components/ui/notice";
import { client } from "@/lib/api-client";

/**
 * The one-time banner after the server removed a password that was set before the email was
 * verified. The API clears the notice as it answers, so a later answer is always "nothing": the
 * banner only ever turns on (until dismissed), and a failed ask just shows nothing.
 */
export function CredentialDroppedNotice() {
  const t = useTranslations("dashboard");
  const tv = useTranslations("videos");
  const [show, setShow] = useState(false);

  useEffect(() => {
    // No "ignore after unmount" guard on purpose: under StrictMode the effect runs twice, the
    // first call consumes the notice, and dropping its answer would lose the banner for good.
    client.me
      .takeNotices()
      .then((response) => {
        if (response.data?.credentialDropped) setShow(true);
      })
      .catch(() => {
        // Best effort: a missed banner is not worth an error on the page.
      });
  }, []);

  if (!show) return null;

  return (
    <Notice
      icon={<KeyRound size={18} />}
      title={t("credentialDroppedTitle")}
      detail={tv("credentialDroppedDetail")}
      actions={
        <>
          <Link to="/account" {...buttonProps({ size: "sm" })}>
            {t("credentialDroppedAction")}
          </Link>
          <button type="button" onClick={() => setShow(false)} {...quietLinkProps()}>
            {t("credentialDroppedDismiss")}
          </button>
        </>
      }
    />
  );
}
