import { useTranslations } from "@kaipu/i18n";

import { Card } from "@/components/ui/card";
import { PageHeading } from "@/components/ui/page-heading";
import { PageStack } from "@/components/ui/page-stack";
import { UploadsOffNotice } from "@/components/videos/uploads-off-notice";
import { useAccountStorage } from "@/hooks/use-account";

import { StorageView } from "./storage-view";

export function StoragePage() {
  const t = useTranslations("storageCloud");
  const storage = useAccountStorage();
  return (
    <PageStack>
      <PageHeading title={t("pageTitle")} description={t("pageDescription")} />
      <UploadsOffNotice />
      <Card>
        <StorageView
          view={storage.view}
          plan={storage.plan}
          refreshing={storage.refreshing}
          onRefresh={storage.refresh}
        />
      </Card>
    </PageStack>
  );
}
