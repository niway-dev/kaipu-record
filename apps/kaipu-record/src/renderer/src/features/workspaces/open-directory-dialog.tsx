import React from "react";
import { useTranslations } from "@kaipu/i18n";
import { Button, ModalActions, ModalButton, ModalOverlay, ModalTitle } from "@kaipu/ui";
import type {
  DirectoryOpenList,
  DirectoryOpenRefusal,
  DirectoryOpenRow,
  WorkspaceView,
} from "@shared/types/workspaces";
import { uiArea } from "@renderer/lib/ui-area";
import { WorkspaceTile } from "./workspace-switcher";
import styles from "./open-directory-dialog.module.css";

/**
 * The directory's rows for "Open one of my workspaces…". Lists once on mount and again on demand
 * (`refresh`), which the hook also calls whenever the window regains focus. It is keyed by the
 * signed-in user id (null: nothing to list): credentials can move from one account to another
 * with no signed-out step, and the previous account's rows must not show under the new one.
 */
export function useOpenList(userId: string | null): {
  list: DirectoryOpenList | null;
  refresh: () => Promise<void>;
} {
  const [list, setList] = React.useState<DirectoryOpenList | null>(null);
  const live = React.useRef(true);
  // Refreshes can overlap (mount, focus, after a remove); only the latest one may apply.
  const latest = React.useRef(0);
  React.useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const refresh = React.useCallback(async (): Promise<void> => {
    if (userId === null) return;
    const sequence = ++latest.current;
    const apply = (next: DirectoryOpenList): void => {
      if (live.current && sequence === latest.current) setList(next);
    };
    try {
      apply(await window.electronAPI.workspaceDirectory.listForOpening());
    } catch {
      apply({ ok: false, reason: "failed" });
    }
  }, [userId]);
  React.useEffect(() => {
    // A new id (or none) invalidates any in-flight response for the old one and its cached rows.
    latest.current += 1;
    setList(null);
    if (userId !== null) void refresh();
  }, [userId, refresh]);
  React.useEffect(() => {
    const onFocus = (): void => void refresh();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [refresh]);
  return { list, refresh };
}

/** True when the list holds a workspace this machine does not have yet. */
export function hasOpenable(list: DirectoryOpenList | null): boolean {
  return list?.ok === true && list.rows.some((row) => !row.alreadyHere);
}

type Refusal = "different" | "not-a-workspace" | "waiting" | "switch-refused" | "other";

function refusalOf(reason: DirectoryOpenRefusal): Refusal | null {
  switch (reason) {
    case "cancelled":
    case "busy":
      return null;
    case "different":
    case "not-a-workspace":
    case "waiting":
    case "switch-refused":
      return reason;
    case "signed-out":
    case "flag-off":
    case "unknown":
    case "not-openable":
    case "read-only":
    case "unreadable":
    case "failed":
      return "other";
  }
}

function DirectoryOpenRowView({
  row,
  onChanged,
  onOpened,
}: {
  row: DirectoryOpenRow;
  onChanged: () => void;
  onOpened: () => void;
}): React.JSX.Element {
  const t = useTranslations("workspaceDirectory");
  const tCloud = useTranslations("workspaceCloud");
  const [busy, setBusy] = React.useState(false);
  const [refusal, setRefusal] = React.useState<Refusal | null>(null);
  const [removeFailed, setRemoveFailed] = React.useState(false);
  const [removing, setRemoving] = React.useState(false);

  const providerName = (id: string): string => {
    switch (id) {
      case "google-drive":
        return tCloud("location_google-drive");
      case "onedrive":
        return tCloud("location_onedrive");
      case "icloud":
        return tCloud("location_icloud");
      case "cloud-provider":
        return tCloud("location_cloud-provider");
      default:
        return id;
    }
  };
  const cloud = row.connection.kind === "cloud-folder" ? row.connection : null;
  const provider = cloud ? providerName(cloud.provider) : "";
  const account = cloud?.account ?? "";
  const onMachines =
    row.seenOn.length > 0 ? t("onMachines", { machines: row.seenOn.join(", ") }) : null;
  // A cloud folder's meta line is its location; a choose-copy row has no other place to name
  // the machines, so they join that line. Every other row names them only when it has no cloud folder.
  const connection = cloud
    ? [
        provider,
        cloud.account,
        cloud.folder,
        ...(row.verdict === "choose-copy" && !row.alreadyHere && onMachines ? [onMachines] : []),
      ].join(" · ")
    : onMachines;

  let status: string;
  let actionLabel: string | null = null;
  if (row.alreadyHere) status = t("alreadyHere");
  else
    switch (row.verdict) {
      case "open":
        status = "";
        actionLabel = t("open");
        break;
      case "install-drive":
        status = t("installDrive", { provider, account });
        break;
      case "waiting-sync":
        status = t("waitingSync", { provider });
        break;
      case "unsupported-platform":
        status = t(
          row.platform === "linux"
            ? "unsupportedLinux"
            : row.platform === "windows"
              ? "unsupportedWindows"
              : "unsupportedOther",
        );
        break;
      case "choose-copy":
        // The meta line already names the machines, so this line says what to do instead.
        status = row.seenOn.length > 0 ? t("pickFolder") : t("notSeenAnywhere");
        actionLabel = t("chooseCopy");
        break;
      default:
        status = t("invalidEntry");
    }

  const act = (): void => {
    setBusy(true);
    setRefusal(null);
    void window.electronAPI.workspaceDirectory
      .openFromDirectory(row.workspaceId)
      .then((result) => {
        if (result.ok) onOpened();
        else {
          const next = refusalOf(result.reason);
          setRefusal(next);
          // The row is out of date: re-list it (registered then refused the switch, removed from
          // the account elsewhere, or no longer openable).
          if (
            result.reason === "switch-refused" ||
            result.reason === "unknown" ||
            result.reason === "not-openable"
          ) {
            onChanged();
          }
        }
      })
      .catch(() => setRefusal("other"))
      .finally(() => setBusy(false));
  };
  const remove = (): void => {
    setRemoving(true);
    setRemoveFailed(false);
    void window.electronAPI.workspaceDirectory
      .removeFromAccount(row.workspaceId)
      .then((result) => {
        if (result.ok) onChanged();
        else setRemoveFailed(true);
      })
      .catch(() => setRemoveFailed(true))
      .finally(() => setRemoving(false));
  };

  const name = row.name;
  return (
    <div {...uiArea("openDirectory.row")} className={styles.row}>
      <WorkspaceTile
        workspace={{
          color: row.color as WorkspaceView["color"],
          initials: row.initials,
        }}
        size={22}
      />
      <div className={styles.text}>
        <span className={styles.name} title={name}>
          {name}
        </span>
        {connection && (
          <span className={styles.connection} title={connection}>
            {connection}
          </span>
        )}
        {status && <span className={styles.verdict}>{status}</span>}
        {refusal && (
          <span role="alert" className={styles.error}>
            {t(`refusal_${refusal}`)}
          </span>
        )}
        {removeFailed && (
          <span role="alert" className={styles.error}>
            {t("removeFailed")}
          </span>
        )}
      </div>
      <div className={styles.actions}>
        {actionLabel && !row.alreadyHere && (
          <Button
            variant="primary"
            size="sm"
            disabled={busy}
            aria-label={t(row.verdict === "open" ? "openLabel" : "chooseCopyLabel", { name })}
            onClick={act}
          >
            {actionLabel}
          </Button>
        )}
        <Button
          variant="outline"
          size="sm"
          disabled={removing}
          aria-label={t("removeLabel", { name })}
          onClick={remove}
        >
          {t("removeFromAccount")}
        </Button>
      </div>
    </div>
  );
}

/** "Open one of your workspaces": the account's directory, one row per entry (features/workspace-directory). */
export function OpenDirectoryDialog({
  list,
  refresh,
  onClose,
}: {
  list: DirectoryOpenList | null;
  refresh: () => Promise<void>;
  onClose: () => void;
}): React.JSX.Element {
  const t = useTranslations("workspaceDirectory");
  const tc = useTranslations("common");
  const rows = list?.ok ? list.rows : [];
  return (
    <ModalOverlay onCancel={onClose} labelledBy="open-directory-title" size="wide">
      <div {...uiArea("openDirectory.dialog")} className={styles.dialog}>
        <div className={styles.header}>
          <ModalTitle id="open-directory-title">{t("openTitle")}</ModalTitle>
        </div>
        <div className={styles.body}>
          {list && !list.ok && (
            <p role="status" className={styles.message}>
              {t("loadFailed")}
            </p>
          )}
          {list?.ok && rows.length === 0 && (
            <p role="status" className={styles.message}>
              {t("empty")}
            </p>
          )}
          {rows.map((row) => (
            <DirectoryOpenRowView
              key={row.workspaceId}
              row={row}
              onChanged={() => void refresh()}
              onOpened={onClose}
            />
          ))}
        </div>
        <div className={styles.footer}>
          <ModalActions>
            <ModalButton variant="ghost" onClick={onClose}>
              {tc("close")}
            </ModalButton>
          </ModalActions>
        </div>
      </div>
    </ModalOverlay>
  );
}
