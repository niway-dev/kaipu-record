import { useTranslations, type Messages } from "@kaipu/i18n";
import type { Availability } from "@shared/types/library-item";
import type { LibraryVideo } from "@renderer/features/library/types";
import { useFlag } from "@renderer/features/analytics/use-flag";
import { uiArea } from "@renderer/lib/ui-area";
import { transferLine } from "@renderer/features/transfers/transfer-copy";
import styles from "./storage-meta.module.css";

type LibraryMessageKey = keyof Messages["library"];

/** Maps the `availability` axis to its i18n label key. */
const AVAILABILITY_LABEL_KEYS: Record<Availability, LibraryMessageKey> = {
  local: "availabilityLocal",
  cloud: "availabilityCloud",
  "local-and-cloud": "availabilityBoth",
  "local-unavailable": "availabilityLocalUnavailable",
  unverified: "availabilityUnverified",
};

/**
 * The single location status shared by the card, row and detail page: a dot +
 * label for where the asset lives, plus a second line for an active transfer or
 * local changes the cloud copy hasn't seen yet. The location label stays visible
 * while a transfer runs.
 */
export function StorageMeta({ video }: { video: LibraryVideo }): React.JSX.Element {
  const t = useTranslations("library");
  const tt = useTranslations("transfers");
  const cloudTransfers = useFlag("cloud-uploads");
  const line = cloudTransfers
    ? transferLine(tt, { state: video.transfer.state, progress: video.transfer.progress })
    : null;

  return (
    <span className={styles.stored}>
      <span className={styles.line}>
        <span className={styles.dot} data-availability={video.availability} />
        {t(AVAILABILITY_LABEL_KEYS[video.availability])}
      </span>
      {line && (
        <span
          {...uiArea("library.transferStatus")}
          className={styles.transferLine}
          data-transfer-state={video.transfer.state}
        >
          {line}
        </span>
      )}
      {video.stillCopying && (
        <span className={styles.comparisonLine}>{t("stillCopyingLabel")}</span>
      )}
      {video.notInLibrary && !video.stillCopying && (
        <span className={styles.comparisonLine}>{t("notInLibraryLabel")}</span>
      )}
      {video.metadataIssue && !video.notInLibrary && (
        <span className={styles.comparisonLine}>{t("metadataUnreadable")}</span>
      )}
      {video.comparison === "local-changes" && (
        <span className={styles.comparisonLine}>
          {cloudTransfers ? t("comparisonLocalChangesCloud") : t("comparisonLocalChanges")}
        </span>
      )}
    </span>
  );
}
