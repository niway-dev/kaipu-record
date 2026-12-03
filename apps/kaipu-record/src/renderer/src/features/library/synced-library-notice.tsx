import { useState } from "react";
import { CircleHelp } from "lucide-react";
import { useTranslations } from "@kaipu/i18n";
import { ModalActions, ModalButton, ModalOverlay, ModalText, ModalTitle } from "@kaipu/ui";
import { useSyncedLibrary } from "@renderer/features/workspaces/synced-library";
import { uiArea } from "@renderer/lib/ui-area";
import styles from "./synced-library-notice.module.css";

const HELP_POINTS = ["EditOneMac", "AppearAfterUpload", "DownloadFirst", "OutsideMedia"] as const;

/**
 * The Library header's two extras for a shared library (synced workspace, flag on): what the
 * folder check is doing while the provider is slow, and the "Use one library on several Macs"
 * panel (AC6). Renders nothing for a plain workspace (AC7).
 */
export function SyncedLibraryNotice({ checking }: { checking: boolean }): React.JSX.Element | null {
  const t = useTranslations("library");
  const synced = useSyncedLibrary();
  const [helpOpen, setHelpOpen] = useState(false);
  if (!synced) return null;
  return (
    <>
      {checking && (
        <span {...uiArea("library.folderStatus")} className={styles.status} role="status">
          {t("checkingFolder")}
        </span>
      )}
      <button
        {...uiArea("library.helpLink")}
        type="button"
        className={styles.help}
        onClick={() => setHelpOpen(true)}
      >
        <CircleHelp size={14} strokeWidth={1.8} aria-hidden />
        {t("sharedLibraryHelpTitle")}
      </button>
      {helpOpen && (
        <ModalOverlay onCancel={() => setHelpOpen(false)} labelledBy="shared-library-help-title">
          <div {...uiArea("library.sharedLibraryHelp")}>
            <ModalTitle id="shared-library-help-title">{t("sharedLibraryHelpTitle")}</ModalTitle>
            <ModalText>{t("sharedLibraryHelpIntro")}</ModalText>
            <ul className={styles.points}>
              {HELP_POINTS.map((key) => (
                <li key={key}>{t(`sharedLibraryHelp${key}`)}</li>
              ))}
            </ul>
          </div>
          <ModalActions>
            <ModalButton variant="ghost" onClick={() => setHelpOpen(false)}>
              {t("sharedLibraryHelpDone")}
            </ModalButton>
          </ModalActions>
        </ModalOverlay>
      )}
    </>
  );
}
