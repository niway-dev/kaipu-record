import { Info } from "lucide-react";
import { useTranslations } from "@kaipu/i18n";

import { useDiscovery } from "@/components/app/discovery-context";
import { Notice } from "@/components/ui/notice";

/** Shown only on a server with no file storage: it lists what it has and takes nothing new. */
export function UploadsOffNotice() {
  const t = useTranslations("videos");
  if (useDiscovery().capabilities.cloudUploads) return null;
  return (
    <Notice icon={<Info size={18} />} title={t("uploadsOffTitle")} detail={t("uploadsOffBody")} />
  );
}
