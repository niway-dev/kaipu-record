import React from "react";
import { useTranslations } from "@kaipu/i18n";
import { Input, Row, Toggle } from "@kaipu/ui";
import type { WorkspaceView } from "@shared/types/workspaces";
import styles from "@renderer/pages/settings/settings-page.module.css";

/**
 * The "Show on my other machines" switch for one workspace (features/workspace-directory). Publishing is offered only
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
    <>
      <Row
        label={workspace.name}
        description={t("switchLabel")}
        action={
          <Toggle
            aria-label={`${t("switchLabel")}: ${workspace.name}`}
            checked={optimistic ?? published}
            disabled={readOnly || !signedIn}
            onChange={change}
          />
        }
      />
      {/* Own lines, because the Row description is a single ellipsized line. */}
      {!signedIn && <p className={styles.rowNote}>{t("signedOutHelper")}</p>}
      {failed && (
        <p role="alert" className={styles.rowNote}>
          {t("updateFailed")}
        </p>
      )}
    </>
  );
}

/** This machine's name in the account's directory; empty resets to the default. */
export function InstallationLabelField(): React.JSX.Element {
  const t = useTranslations("workspaceDirectory");
  const [value, setValue] = React.useState("");
  const [loaded, setLoaded] = React.useState(false);
  const draft = React.useRef("");
  const saved = React.useRef<string | null>(null);
  const pending = React.useRef<string | null>(null);
  const show = (next: string): void => {
    draft.current = next;
    setValue(next);
  };
  React.useEffect(() => {
    let live = true;
    void window.electronAPI.workspaceDirectory
      .getInstallationLabel()
      .then((label) => {
        if (!live) return;
        saved.current = label;
        show(label);
        setLoaded(true);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);
  const save = (): void => {
    if (saved.current === null || value === (pending.current ?? saved.current)) return;
    const sent = value;
    pending.current = sent;
    const settle = (): void => {
      if (pending.current === sent) pending.current = null;
    };
    // An answer changes the field only when nothing was typed since the request left.
    void window.electronAPI.workspaceDirectory
      .setInstallationLabel(sent)
      .then((label) => {
        saved.current = label;
        settle();
        if (draft.current === sent) show(label);
      })
      .catch(() => {
        settle();
        if (draft.current === sent && saved.current !== null) show(saved.current);
      });
  };
  return (
    <Row
      label={t("machineNameLabel")}
      action={
        <Input
          aria-label={t("machineNameLabel")}
          value={value}
          disabled={!loaded}
          onChange={(event) => show(event.target.value)}
          onBlur={save}
          onKeyDown={(event) => {
            if (event.key === "Enter") event.currentTarget.blur();
          }}
        />
      }
    />
  );
}
