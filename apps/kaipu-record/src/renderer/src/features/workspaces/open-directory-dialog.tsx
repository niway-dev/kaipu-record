import React from "react";
import { useTranslations } from "@kaipu/i18n";
import { Button, ModalActions, ModalButton, ModalOverlay, ModalTitle, Row } from "@kaipu/ui";
import type { DirectoryOpenList, DirectoryOpenRow, WorkspaceView } from "@shared/types/workspaces";
import styles from "@renderer/pages/settings/settings-page.module.css";
import { uiArea } from "@renderer/lib/ui-area";
import { WorkspaceTile } from "./workspace-switcher";

/**
 * The directory's rows for "Open one of my workspaces…". Lists once on mount and again on demand
 * (`refresh`), which the dialog also calls whenever the window regains focus.
 */
export function useOpenList(enabled: boolean): {
  list: DirectoryOpenList | null;
  refresh: () => Promise<void>;
} {
  const [list, setList] = React.useState<DirectoryOpenList | null>(null);
  const live = React.useRef(true);
  React.useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const refresh = React.useCallback(async (): Promise<void> => {
    try {
      const next = await window.electronAPI.workspaceDirectory.listForOpening();
      if (live.current) setList(next);
    } catch {
      if (live.current) setList({ ok: false, reason: "failed" });
    }
  }, []);
  React.useEffect(() => {
    if (enabled) void refresh();
    else setList(null);
  }, [enabled, refresh]);
  return { list, refresh };
}

/** True when the list holds a workspace this machine does not have yet. */
export function hasOpenable(list: DirectoryOpenList | null): boolean {
  return list?.ok === true && list.rows.some((row) => !row.alreadyHere);
}

type Refusal = "different" | "not-a-workspace" | "waiting" | "other";

function refusalOf(reason: string): Refusal | null {
  if (reason === "cancelled") return null;
  if (reason === "different" || reason === "not-a-workspace" || reason === "waiting") return reason;
  return "other";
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
  const connection = cloud
    ? [provider, cloud.account, cloud.folder].join(" · ")
    : row.seenOn.length > 0
      ? t("onMachines", { machines: row.seenOn.join(", ") })
      : null;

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
        status =
          row.seenOn.length > 0
            ? t("onlyOn", { machines: row.seenOn.join(", ") })
            : t("notSeenAnywhere");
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
        else setRefusal(refusalOf(result.reason));
      })
      .catch(() => setRefusal("other"))
      .finally(() => setBusy(false));
  };
  const remove = (): void => {
    void window.electronAPI.workspaceDirectory
      .removeFromAccount(row.workspaceId)
      .catch(() => undefined)
      .finally(onChanged);
  };

  return (
    <div {...uiArea("openDirectory.row")}>
      <Row
        icon={
          <WorkspaceTile
            workspace={{
              color: row.color as WorkspaceView["color"],
              initials: row.initials,
            }}
            size={22}
          />
        }
        label={row.name}
        description={
          <>
            {connection && <div className={styles.pathValue}>{connection}</div>}
            {status && <div className={styles.pathValue}>{status}</div>}
            {refusal && (
              <div role="alert" className={styles.pathValue}>
                {t(`refusal_${refusal}`)}
              </div>
            )}
          </>
        }
        action={
          <>
            {actionLabel && !row.alreadyHere && (
              <Button variant="primary" size="sm" disabled={busy} onClick={act}>
                {actionLabel}
              </Button>
            )}
            <Button variant="outline" size="sm" onClick={remove}>
              {t("removeFromAccount")}
            </Button>
          </>
        }
      />
    </div>
  );
}

/** "Open one of your workspaces": the account's directory, one row per entry (ADR 0072). */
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
  React.useEffect(() => {
    const onFocus = (): void => void refresh();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [refresh]);
  const rows = list?.ok ? list.rows : [];
  return (
    <ModalOverlay onCancel={onClose} labelledBy="open-directory-title" size="wide">
      <div {...uiArea("openDirectory.dialog")}>
        <ModalTitle id="open-directory-title">{t("openTitle")}</ModalTitle>
        {list && !list.ok && <p role="status">{t("loadFailed")}</p>}
        {list?.ok && rows.length === 0 && <p role="status">{t("loadFailed")}</p>}
        {rows.map((row) => (
          <DirectoryOpenRowView
            key={row.workspaceId}
            row={row}
            onChanged={() => void refresh()}
            onOpened={onClose}
          />
        ))}
        <ModalActions>
          <ModalButton variant="ghost" onClick={onClose}>
            {tc("close")}
          </ModalButton>
        </ModalActions>
      </div>
    </ModalOverlay>
  );
}
