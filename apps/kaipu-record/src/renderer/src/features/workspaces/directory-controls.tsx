import React from "react";
import { useTranslations } from "@kaipu/i18n";
import { Input, Row, Toggle } from "@kaipu/ui";
import type { WorkspaceView } from "@shared/types/workspaces";
import styles from "@renderer/pages/settings/settings-page.module.css";

/**
 * The "Show on my other machines" switch for one workspace (ADR 0072). Publishing is offered only
 * while signed in; a published workspace stays visible when signed out, disabled, so the reader
 * learns why it cannot be removed from the list. The caller hides the row otherwise.
 */
export function WorkspaceDirectoryRow({
  workspace,
  published,
  signedIn,
  readOnly,
}: {
  workspace: WorkspaceView;
  /** The switch's state for the current account, not the raw cached flag. */
  published: boolean;
  signedIn: boolean;
  readOnly: boolean;
}): React.JSX.Element {
  const t = useTranslations("workspaceDirectory");
  // What the switch shows while a request is out; main re-broadcasts the real value after it.
  const [optimistic, setOptimistic] = React.useState<boolean | null>(null);
  const [failed, setFailed] = React.useState(false);
  React.useEffect(() => setOptimistic(null), [published]);

  const change = (next: boolean): void => {
    setOptimistic(next);
    setFailed(false);
    const api = window.electronAPI.workspaceDirectory;
    const revert = (): void => {
      setOptimistic(null);
      setFailed(true);
    };
    void (next ? api.publish(workspace.id) : api.unpublish(workspace.id))
      .then((result) => {
        if (!result.ok) revert();
      })
      .catch(revert);
  };

  return (
    <Row
      label={t("switchLabel")}
      description={
        <>
          <span className={styles.pathValue}>
            {workspace.name}. {t("switchDescription")}
          </span>
          {!signedIn && <span className={styles.pathValue}> {t("signedOutHelper")}</span>}
          {failed && (
            <span role="alert" className={styles.pathValue}>
              {" "}
              {t("updateFailed")}
            </span>
          )}
        </>
      }
      action={
        <Toggle
          aria-label={`${t("switchLabel")}: ${workspace.name}`}
          checked={optimistic ?? published}
          disabled={readOnly || !signedIn}
          onChange={change}
        />
      }
    />
  );
}

/** This machine's name in the account's directory; empty resets to the default. */
export function InstallationLabelField(): React.JSX.Element {
  const t = useTranslations("workspaceDirectory");
  const [value, setValue] = React.useState("");
  React.useEffect(() => {
    let live = true;
    void window.electronAPI.workspaceDirectory
      .getInstallationLabel()
      .then((label) => live && setValue(label))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);
  const save = (): void => {
    void window.electronAPI.workspaceDirectory
      .setInstallationLabel(value)
      .then(setValue)
      .catch(() => undefined);
  };
  return (
    <Row
      label={t("machineNameLabel")}
      action={
        <Input
          aria-label={t("machineNameLabel")}
          value={value}
          onChange={(event) => setValue(event.target.value)}
          onBlur={save}
          onKeyDown={(event) => {
            if (event.key === "Enter") event.currentTarget.blur();
          }}
        />
      }
    />
  );
}
