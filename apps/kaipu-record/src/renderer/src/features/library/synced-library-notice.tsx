import { CircleHelp } from "lucide-react";
import { useTranslations } from "@kaipu/i18n";
import { useSyncedLibrary } from "@renderer/features/workspaces/synced-library";
import { uiArea } from "@renderer/lib/ui-area";
import styles from "./synced-library-notice.module.css";

/** Public website that hosts the help pages (same base as the legal documents). */
const WEB_URL = (import.meta.env.VITE_PUBLIC_WEB_URL ?? "https://kaipu.app").replace(/\/$/, "");

/** "Use one library on several Macs" (AC6). */
export const SHARED_LIBRARY_HELP_URL = `${WEB_URL}/help/use-one-library-on-several-macs`;

/**
 * The Library header's two extras for a shared library (synced workspace, flag on): what the
 * folder check is doing while the provider is slow, and the help page. Renders nothing for a
 * plain workspace (AC7).
 */
export function SyncedLibraryNotice({ checking }: { checking: boolean }): React.JSX.Element | null {
  const t = useTranslations("library");
  const synced = useSyncedLibrary();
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
        onClick={() => window.open(SHARED_LIBRARY_HELP_URL, "_blank")}
      >
        <CircleHelp size={14} strokeWidth={1.8} aria-hidden />
        {t("sharedLibraryHelp")}
      </button>
    </>
  );
}
