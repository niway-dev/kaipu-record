// Rationale and contracts: features/server-profiles.md
import React from "react";
import {
  Badge,
  Button,
  Input,
  ModalActions,
  ModalButton,
  ModalOverlay,
  ModalText,
  ModalTitle,
  Row,
} from "@kaipu/ui";
import { useTranslations, type Messages } from "@kaipu/i18n";
import { serverIdentityStrings, typedAddressStrings } from "@shared/server-context";
import type { ServerCheckFailure, ServerCheckResult, ServerListItem } from "@shared/types/servers";
import { hideFromAnalytics } from "@renderer/features/analytics/analytics-client";
import { reportError } from "@renderer/features/analytics/report-error";
import { serverContext } from "@renderer/features/servers/use-server";
import { uiArea } from "@renderer/lib/ui-area";
import { Section } from "./settings-panel";
import styles from "./server-settings.module.css";

const FAILURE_KEYS: Record<ServerCheckFailure, keyof Messages["servers"]> = {
  "invalid-address": "invalidAddress",
  "insecure-address": "insecureAddress",
  "already-added": "alreadyAdded",
  "no-connection": "noConnection",
  "not-kaipu": "notKaipu",
  "newer-protocol": "newerProtocol",
  redirected: "redirected",
};

type AddStep =
  | { kind: "address" }
  | { kind: "checking" }
  | { kind: "failed"; reason: ServerCheckFailure | "failed"; redirectOrigin?: string }
  | { kind: "found"; origin: string; name: string }
  | { kind: "added"; origin: string; name: string };

/** The dialog that reads a server's discovery document, shows what it found, then saves it. */
function AddServerDialog({
  onClose,
  onAdded,
  onSwitch,
}: {
  onClose: () => void;
  onAdded: () => void;
  onSwitch: (origin: string) => void;
}): React.JSX.Element {
  const t = useTranslations("servers");
  const tc = useTranslations("common");
  const [address, setAddress] = React.useState("");
  const [step, setStep] = React.useState<AddStep>({ kind: "address" });
  // A check answers seconds later; a closed dialog or an edited address makes it stale.
  const attempt = React.useRef(0);
  React.useEffect(() => {
    // The overlay takes focus as it mounts, and child effects run first: take it back.
    document.getElementById("server-address")?.focus();
    return () => {
      attempt.current += 1;
    };
  }, []);

  const run = async (
    call: (value: string) => Promise<ServerCheckResult>,
    next: "found" | "added",
  ): Promise<void> => {
    const mine = ++attempt.current;
    setStep({ kind: "checking" });
    // Before anything can fail: no report may carry another server's address or name.
    hideFromAnalytics(typedAddressStrings(address));
    try {
      const result = await call(address);
      if (result.ok) hideFromAnalytics(serverIdentityStrings(result));
      else if (result.redirectOrigin) {
        hideFromAnalytics(serverIdentityStrings({ origin: result.redirectOrigin, name: "" }));
      }
      if (next === "added" && result.ok) onAdded();
      if (mine !== attempt.current) return;
      setStep(
        result.ok
          ? { kind: next, origin: result.origin, name: result.name }
          : { kind: "failed", reason: result.reason, redirectOrigin: result.redirectOrigin },
      );
    } catch (error) {
      reportError("Could not add the server", error);
      if (mine === attempt.current) setStep({ kind: "failed", reason: "failed" });
    }
  };

  const check = (): void => {
    if (address.trim()) void run((value) => window.electronAPI.servers.check(value), "found");
  };

  if (step.kind === "added") {
    return (
      <ModalOverlay onCancel={onClose} labelledBy="server-add-title">
        <div {...uiArea("settingsApp.serverAdd")}>
          <ModalTitle id="server-add-title">{t("addedTitle", { name: step.name })}</ModalTitle>
          <ModalText>{t("addedBody")}</ModalText>
          <ModalActions>
            <ModalButton variant="ghost" onClick={onClose}>
              {t("later")}
            </ModalButton>
            <ModalButton variant="primary" onClick={() => onSwitch(step.origin)}>
              {t("switchNow")}
            </ModalButton>
          </ModalActions>
        </div>
      </ModalOverlay>
    );
  }

  return (
    <ModalOverlay onCancel={onClose} labelledBy="server-add-title">
      <form
        {...uiArea("settingsApp.serverAdd")}
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          if (step.kind === "address" || step.kind === "failed") check();
        }}
      >
        <ModalTitle id="server-add-title">{t("addTitle")}</ModalTitle>
        <div className={styles.field}>
          <Input
            id="server-address"
            label={t("addressLabel")}
            placeholder={t("addressPlaceholder")}
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            value={address}
            onChange={(event) => {
              attempt.current += 1;
              setAddress(event.target.value);
              setStep({ kind: "address" });
            }}
          />
          {step.kind === "failed" && (
            <p className={styles.error} role="alert">
              {step.reason === "failed"
                ? t("failed")
                : t(FAILURE_KEYS[step.reason], { origin: step.redirectOrigin ?? "" })}
            </p>
          )}
          {step.kind === "found" && (
            <div className={styles.found}>
              <strong>{step.name}</strong>
              <span className={styles.address}>{step.origin}</span>
              <span className={styles.warning}>{t("foundWarning")}</span>
            </div>
          )}
        </div>
        <ModalActions>
          <ModalButton variant="ghost" onClick={onClose}>
            {tc("cancel")}
          </ModalButton>
          {step.kind === "found" ? (
            <ModalButton
              variant="primary"
              onClick={() => void run((value) => window.electronAPI.servers.add(value), "added")}
            >
              {t("addConfirm")}
            </ModalButton>
          ) : (
            <ModalButton
              variant="primary"
              disabled={step.kind === "checking" || !address.trim()}
              onClick={check}
            >
              {t(step.kind === "checking" ? "checking" : "check")}
            </ModalButton>
          )}
        </ModalActions>
      </form>
    </ModalOverlay>
  );
}

/**
 * Settings → App → "Server": the server this run talks to, the others on the list, and the ways
 * to add, switch and remove one. Switching restarts the app (features/server-profiles).
 */
export function ServerSettings(): React.JSX.Element | null {
  const t = useTranslations("servers");
  const tc = useTranslations("common");
  const [servers, setServers] = React.useState<ServerListItem[]>([]);
  const [adding, setAdding] = React.useState(false);
  const [switching, setSwitching] = React.useState<ServerListItem | null>(null);
  const [removing, setRemoving] = React.useState<ServerListItem | null>(null);
  const [unreachable, setUnreachable] = React.useState(false);
  const api = window.electronAPI?.servers;

  // Every list read hides the added servers: a failed switch or remove may name one.
  const show = React.useCallback((list: ServerListItem[]): void => {
    for (const server of list) {
      if (server.kind === "custom") hideFromAnalytics(serverIdentityStrings(server));
    }
    setServers(list);
  }, []);

  const refresh = React.useCallback(async (): Promise<void> => {
    try {
      show((await window.electronAPI?.servers?.list()) ?? []);
    } catch (error) {
      reportError("Could not read the server list", error);
    }
  }, [show]);

  React.useEffect(() => {
    void refresh();
    // Kaipu Cloud being unreachable is being offline, which the Cloud page already says.
    if (serverContext().kind !== "custom") return;
    let live = true;
    window.electronAPI.servers
      .reachable()
      .then((reachable) => {
        if (live) setUnreachable(!reachable);
      })
      .catch((error: unknown) => reportError("Could not reach the server", error));
    return () => {
      live = false;
    };
  }, [refresh]);

  if (!api) return null;

  const switchTo = (origin: string): void => {
    setSwitching(null);
    setAdding(false);
    api.switchTo(origin).catch((error: unknown) => reportError(t("failed"), error));
  };

  const remove = (origin: string): void => {
    setRemoving(null);
    api
      .remove(origin)
      .catch((error: unknown) => reportError(t("failed"), error))
      .finally(() => void refresh());
  };

  // The queue count is read again as the dialog opens: it changes while the page is open.
  const askRemove = (server: ServerListItem): void => {
    void api
      .list()
      .then((latest) => {
        show(latest);
        setRemoving(latest.find((item) => item.origin === server.origin) ?? server);
      })
      .catch(() => setRemoving(server));
  };

  return (
    <Section ui={uiArea("settingsApp.server")} title={t("title")}>
      <p className={styles.description}>{t("description")}</p>
      {servers.map((server) => (
        <Row
          key={server.origin}
          label={server.name}
          description={server.origin}
          action={
            server.active ? (
              <Badge variant="success">{t("active")}</Badge>
            ) : (
              <span className={styles.actions}>
                <Button variant="outline" size="sm" onClick={() => setSwitching(server)}>
                  {t("switch")}
                </Button>
                {server.kind === "custom" && (
                  <Button variant="ghost" size="sm" onClick={() => askRemove(server)}>
                    {t("remove")}
                  </Button>
                )}
              </span>
            )
          }
        />
      ))}
      {unreachable && (
        <p className={styles.notice} role="status">
          {t("unreachable", { name: serverContext().name })}
        </p>
      )}
      <div className={styles.add}>
        <Button variant="outline" size="sm" onClick={() => setAdding(true)}>
          {t("add")}
        </Button>
      </div>

      {adding && (
        <AddServerDialog
          onClose={() => setAdding(false)}
          onAdded={() => void refresh()}
          onSwitch={switchTo}
        />
      )}
      {switching && (
        <ModalOverlay onCancel={() => setSwitching(null)} labelledBy="server-switch-title">
          <div {...uiArea("settingsApp.serverSwitch")}>
            <ModalTitle id="server-switch-title">
              {t("switchTitle", { name: switching.name })}
            </ModalTitle>
            <ModalText>{t("switchBody")}</ModalText>
            <ModalActions>
              <ModalButton variant="ghost" onClick={() => setSwitching(null)}>
                {tc("cancel")}
              </ModalButton>
              <ModalButton variant="primary" onClick={() => switchTo(switching.origin)}>
                {t("switch")}
              </ModalButton>
            </ModalActions>
          </div>
        </ModalOverlay>
      )}
      {removing && (
        <ModalOverlay onCancel={() => setRemoving(null)} labelledBy="server-remove-title">
          <div {...uiArea("settingsApp.serverRemove")}>
            <ModalTitle id="server-remove-title">
              {t("removeTitle", { name: removing.name })}
            </ModalTitle>
            <ModalText>
              {t("removeBody")}
              {removing.queuedUploads > 0 && (
                <span className={styles.queued}>
                  {t("removeQueued", { count: removing.queuedUploads })}
                </span>
              )}
            </ModalText>
            <ModalActions>
              <ModalButton variant="ghost" onClick={() => setRemoving(null)}>
                {tc("cancel")}
              </ModalButton>
              <ModalButton variant="danger" onClick={() => remove(removing.origin)}>
                {t("removeConfirm")}
              </ModalButton>
            </ModalActions>
          </div>
        </ModalOverlay>
      )}
    </Section>
  );
}
