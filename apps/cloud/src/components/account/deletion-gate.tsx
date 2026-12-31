import type { ReactNode } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useFormatter, useTranslations } from "@kaipu/i18n";
import { Trash2 } from "lucide-react";

import { AccountControls } from "@/components/shell/account-controls";
import { Button } from "@/components/ui/button";
import { FormMessage } from "@/components/ui/form-message";
import { Notice } from "@/components/ui/notice";
import { PageStack } from "@/components/ui/page-stack";
import { useDeletionStatus } from "@/hooks/use-account";
import { client } from "@/lib/api-client";

/**
 * Stands in for every signed-in page while the account waits to be deleted: the server refuses
 * everything else, so the one thing to offer is Restore. Nothing mounts until the status is known;
 * a status that cannot be read shows the page, which reports its own failures.
 */
export function DeletionGate({ children }: { children: ReactNode }) {
  const t = useTranslations("account");
  const format = useFormatter();
  const queryClient = useQueryClient();
  const status = useDeletionStatus();
  const restore = useMutation({
    mutationFn: () => client.account.restore(),
    // Everything read while scheduled was a refusal.
    onSuccess: () => queryClient.resetQueries(),
  });

  if (status.isPending) return null;
  if (status.data?.status !== "scheduled") return children;
  return (
    <PageStack>
      <Notice
        tone="danger"
        icon={<Trash2 size={18} />}
        title={t("deleteScheduled", {
          date: format.dateTime(new Date(status.data.scheduledAt), { dateStyle: "long" }),
        })}
        detail={t("deleteScheduledDetail")}
        actions={
          <Button
            size="sm"
            variant="pink"
            onClick={() => restore.mutate()}
            disabled={restore.isPending}
          >
            {restore.isPending ? t("restoring") : t("restore")}
          </Button>
        }
      />
      {restore.isError ? <FormMessage tone="error">{t("restoreFailed")}</FormMessage> : null}
      <AccountControls />
    </PageStack>
  );
}
