import { RefreshCw, TriangleAlert } from "lucide-react";
import { useTranslations } from "@kaipu/i18n";

import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";

/** A request that failed, with the one thing to do about it. */
export function LoadErrorNotice({ title, onRetry }: { title: string; onRetry: () => void }) {
  const t = useTranslations("dashboard");
  return (
    <Notice
      role="alert"
      icon={<TriangleAlert size={18} />}
      title={title}
      actions={
        <Button size="sm" icon={<RefreshCw size={15} aria-hidden />} onClick={onRetry}>
          {t("retry")}
        </Button>
      }
    />
  );
}
