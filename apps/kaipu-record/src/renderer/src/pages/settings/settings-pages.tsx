import React from "react";
import { useNavigate } from "react-router-dom";
import { Cloud, FolderSync, Mic, Monitor, MousePointerClick, Video } from "lucide-react";
import { openReconcileDialog } from "@renderer/features/library/reconcile/reconcile-store";
import { useTranslations } from "@kaipu/i18n";
import { isWindowsHost } from "@renderer/features/shortcuts/host-platform";
import { ModalActions, ModalButton, ModalOverlay, ModalText, ModalTitle, Row } from "@kaipu/ui";
import { Button } from "@kaipu/ui";
import { Toggle } from "@kaipu/ui";
import { showToast } from "@renderer/ui/toast-store";
import { Select } from "@renderer/ui/select";
import { useOnboarding } from "@renderer/features/onboarding";
import { usePermissions, useAccessibility } from "@renderer/features/permissions";
import { useWorkspaces } from "@renderer/features/workspaces/workspaces-context";
import { useFlag } from "@renderer/features/analytics/use-flag";
import {
  InstallationLabelField,
  WorkspaceDirectoryRow,
} from "@renderer/features/workspaces/directory-controls";
import {
  OpenDirectoryDialog,
  hasOpenable,
  useOpenList,
} from "@renderer/features/workspaces/open-directory-dialog";
import { useAuthStatus } from "@renderer/features/auth/use-auth-status";
import { isSyncedLibrary } from "@renderer/features/workspaces/synced-library";
import { WorkspaceTile } from "@renderer/features/workspaces/workspace-switcher";
import type { WorkspaceView } from "@shared/types/workspaces";
import {
  SIM_ACCOUNTS,
  SIM_CAPACITIES,
  SIM_TRANSFERS,
  useStorageSimulator,
  writeStorageSimulator,
  type SimAccount,
  type SimCapacity,
  type SimTransfers,
} from "@renderer/features/storage-cloud/dev-storage-simulator";
import {
  DEV_UPDATE_SCENARIOS,
  readDevUpdateScenarioKey,
  writeDevUpdateScenario,
} from "@renderer/features/updater/dev-update-simulator";
import { DEFAULT_QUALITY } from "@shared/recording-quality";
import { DEFAULT_EXPORT_QUALITY, type PermissionKind } from "@shared/types";
import { useAppSettings } from "./use-app-settings";
import { LanguageSettings } from "./language-settings";
import { ThemeSettings } from "./theme-settings";
import { UpdateSettings } from "./update-settings";
import { RecordingQualitySettings } from "./recording-quality-settings";
import { ExportQualitySettings } from "./export-quality-settings";
import { ScreenshotAfterCaptureSettings } from "./screenshot-after-capture-settings";
import { ScreenshotCopySettings } from "./screenshot-copy-settings";
import { BrandBadgeSettings } from "./brand-badge-settings";
import { AppWideBadge, OverrideBlock } from "./scope/scope-controls";
import { CountdownSettings } from "./countdown-settings";
import { useTranscriptionStatus } from "@renderer/features/transcription/use-transcription-status";
import { TranscriptionSettings } from "./transcription-settings";
import { DiagnosticsSettings } from "./diagnostics-settings";
import { AdminModeSettings } from "./admin-mode-settings";
import { ServerSettings } from "./server-settings";
import { DeveloperFlagsSection } from "./developer-flags-section";
import { Section, SettingsPanel } from "./settings-panel";
import styles from "./settings-page.module.css";
import { uiArea } from "@renderer/lib/ui-area";

/*
 * Settings pages. Each surfaces only settings wired end to end:
 *   • General           → AppSettings.locale / theme (+ a pointer to /cloud for the account)
 *   • Permissions       → window.electronAPI permission bridge (+ macOS Accessibility)
 *   • Recording quality → AppSettings.recordingQuality → encoder
 *                         + AppSettings.exportQuality → export sheet's preselected row
 *   • Recording         → AppSettings.showBarInRecording / recordingCountdownSeconds / showBrandBadge
 *   • Transcription    → the speech model's download, install and removal
 *   • Files             → the real on-disk recordings vault
 *   • App               → Dock policy, replay the first-run flow, diagnostics opt-out
 *   • Developer         → dev-only overrides (stripped from production)
 * Device pickers are still absent (no backend wiring) — see backlog/settings-roadmap.mdx.
 * Re-add a control only once its IPC + persistence is implemented.
 */

export function GeneralSettingsPage(): React.JSX.Element {
  const t = useTranslations("settings");
  const navigate = useNavigate();
  const { settings, update } = useAppSettings();
  return (
    <SettingsPanel
      ui={uiArea("settingsGeneral.page")}
      title={t("general")}
      subtitle={t("generalDescription")}
      scope="global"
    >
      <Section ui={uiArea("settingsGeneral.language")} title={t("language")}>
        <LanguageSettings />
      </Section>
      <Section ui={uiArea("settingsGeneral.theme")} title={t("theme")}>
        <ThemeSettings
          theme={settings?.theme ?? "dark"}
          onChange={(theme) => void update({ theme })}
        />
      </Section>
      <Section ui={uiArea("settingsGeneral.account")} title={t("account")}>
        <Row
          icon={<Cloud size={16} />}
          label={t("accountMoved")}
          description={t("accountMovedDetail")}
          action={
            <Button variant="outline" size="sm" onClick={() => void navigate("/cloud")}>
              {t("goToCloud")}
            </Button>
          }
        />
      </Section>
    </SettingsPanel>
  );
}

const PERMISSION_ROWS: ReadonlyArray<{
  kind: PermissionKind;
  labelKey: "permissionScreen" | "permissionMic" | "permissionCamera";
  icon: React.ReactNode;
}> = [
  { kind: "screen", labelKey: "permissionScreen", icon: <Monitor size={16} /> },
  { kind: "microphone", labelKey: "permissionMic", icon: <Mic size={16} /> },
  { kind: "camera", labelKey: "permissionCamera", icon: <Video size={16} /> },
];

export function PermissionsSettingsPage(): React.JSX.Element {
  const t = useTranslations("settings");
  const { status, request } = usePermissions();
  // Accessibility sits with the other three OS permissions, not in Recording where the
  // plan first put it: it is the same kind of grant, asked the same way, and this is
  // where a user looks for it. `request` is the Settings-side call to
  // `requestAccessibility()`; the onboarding Accessibility step is the only other one.
  const accessibility = useAccessibility();
  return (
    <SettingsPanel
      ui={uiArea("settingsPermissions.page")}
      title={t("permissions")}
      subtitle={t("permissionsDescription")}
      scope="global"
    >
      <Section ui={uiArea("settingsPermissions.permissions")} title={t("permissions")}>
        {PERMISSION_ROWS.map(({ kind, labelKey, icon }) => {
          const granted = status[kind];
          return (
            <Row
              key={kind}
              icon={icon}
              label={t(labelKey)}
              description={
                <span className={granted ? styles.statusGranted : styles.statusDenied}>
                  {granted ? t("granted") : t("notGranted")}
                </span>
              }
              action={
                <Button variant="outline" size="sm" onClick={() => void request(kind)}>
                  {granted ? t("reRequest") : t("request")}
                </Button>
              }
            />
          );
        })}
        {/* "not-required" off macOS, and on macOS until the first IPC round-trip
            resolves — both correctly hide the row (plans/video-editor-v2/03 § UI:
            "Hidden when the status is not-required"). */}
        {accessibility.status !== "not-required" && (
          <Row
            {...uiArea("settingsPermissions.clickZoom")}
            icon={<MousePointerClick size={16} />}
            label={t("clickZoomLabel")}
            description={
              <span
                className={
                  accessibility.status === "granted" ? styles.statusGranted : styles.statusDenied
                }
              >
                {accessibility.status === "granted" ? t("granted") : t("notGranted")}
              </span>
            }
            action={
              <Button variant="outline" size="sm" onClick={() => void accessibility.request()}>
                {accessibility.status === "granted" ? t("reRequest") : t("request")}
              </Button>
            }
          />
        )}
      </Section>
    </SettingsPanel>
  );
}

export function RecordingQualitySettingsPage(): React.JSX.Element {
  const t = useTranslations("settings");
  const { settings, update } = useAppSettings();
  return (
    <SettingsPanel
      ui={uiArea("settingsRecordingQuality.page")}
      title={t("recordingQuality")}
      subtitle={t("recordingQualityDescription")}
      scope="workspace"
      keys={["recordingQuality", "exportQuality"]}
    >
      <Section
        ui={uiArea("settingsRecordingQuality.recordingQuality")}
        title={t("recordingQuality")}
      >
        <OverrideBlock
          settingKey="recordingQuality"
          fallback={DEFAULT_QUALITY}
          label={t("recordingQuality")}
        >
          {({ value, onChange }) => (
            <RecordingQualitySettings quality={value} onChange={onChange} />
          )}
        </OverrideBlock>
      </Section>
      <Section ui={uiArea("settingsRecordingQuality.exportQuality")} title={t("exportQuality")}>
        <OverrideBlock
          settingKey="exportQuality"
          fallback={DEFAULT_EXPORT_QUALITY}
          label={t("exportQuality")}
        >
          {({ value, onChange }) => <ExportQualitySettings quality={value} onChange={onChange} />}
        </OverrideBlock>
        <Row
          label={t("recordingSavedCard")}
          description={t("recordingSavedCardDescription")}
          action={
            <>
              <AppWideBadge />
              <Toggle
                aria-label={t("recordingSavedCard")}
                checked={settings?.showRecordingSavedCard ?? true}
                onChange={(checked) => void update({ showRecordingSavedCard: checked })}
              />
            </>
          }
        />
      </Section>
    </SettingsPanel>
  );
}

export function RecordingSettingsPage(): React.JSX.Element {
  const t = useTranslations("settings");
  const { settings, update } = useAppSettings();
  return (
    <SettingsPanel
      ui={uiArea("settingsRecording.page")}
      title={t("recording")}
      subtitle={t("recordingDescription")}
      scope="workspace"
      keys={["showBrandBadge"]}
    >
      <Section ui={uiArea("settingsRecording.options")} title={t("recording")}>
        <Row
          label={t("showControlBar")}
          description={t("showControlBarDescription")}
          action={
            <>
              <AppWideBadge />
              <Toggle
                checked={settings?.showBarInRecording ?? false}
                onChange={(checked) => void update({ showBarInRecording: checked })}
              />
            </>
          }
        />
        <CountdownSettings />
        <BrandBadgeSettings />
      </Section>
    </SettingsPanel>
  );
}

/**
 * Settings → Workspaces (was Files): one row per workspace with its folder and state, Show folder,
 * Edit (name and color) and Remove from list, and New workspace (features/workspaces). Remove
 * changes nothing on disk.
 */
export function WorkspacesSettingsPage(): React.JSX.Element {
  const t = useTranslations("settings");
  const tw = useTranslations("workspaces");
  const tc = useTranslations("common");
  const tCloud = useTranslations("workspaceCloud");
  const tDirectory = useTranslations("workspaceDirectory");
  const providerNamed = useFlag("synced-workspaces");
  const directoryOn = useFlag("workspace-directory");
  const auth = useAuthStatus();
  const signedIn = auth.status.kind === "signed-in";
  const userId = auth.status.kind === "signed-in" ? auth.status.userId : null;
  const { state, openCreateDialog, openEditDialog, remove, openFolder, changeFolder } =
    useWorkspaces();
  const [removing, setRemoving] = React.useState<WorkspaceView | null>(null);
  const [openingFromDirectory, setOpeningFromDirectory] = React.useState(false);
  const openList = useOpenList(directoryOn ? userId : null);
  React.useEffect(() => {
    if (!directoryOn || !signedIn) setOpeningFromDirectory(false);
  }, [directoryOn, signedIn]);
  const count = state?.workspaces.length ?? 0;
  // Signed in: every workspace can be published. Signed out: only the published ones, disabled.
  const directoryRows = (state?.workspaces ?? []).filter((w) => signedIn || w.published);
  return (
    <SettingsPanel
      ui={uiArea("settingsWorkspaces.page")}
      title={t("workspaces")}
      subtitle={t("workspacesDescription")}
      scope="global"
    >
      {state?.readOnly && <p className={styles.pathValue}>{tw("readOnly")}</p>}
      <Section ui={uiArea("settingsWorkspaces.list")} title={t("workspaces")}>
        {state?.workspaces.map((workspace) => {
          const isActive = workspace.id === state.activeId;
          const status =
            workspace.state === "unavailable"
              ? tw(`reason_${workspace.reason ?? "missing"}`)
              : isActive
                ? tw("active")
                : null;
          return (
            <Row
              key={workspace.id}
              icon={
                <WorkspaceTile
                  workspace={workspace}
                  size={22}
                  dim={workspace.state === "unavailable"}
                />
              }
              label={workspace.name}
              description={
                <span className={styles.pathValue} title={workspace.path}>
                  {[
                    workspace.path,
                    status,
                    // Behind `synced-workspaces` (decision 13): the provider is named, never configured.
                    isSyncedLibrary(workspace, providerNamed)
                      ? workspace.connection?.labelProvider === "cloud-provider"
                        ? tCloud("syncedFolder")
                        : tCloud("syncedBy", {
                            provider: tCloud(
                              `location_${workspace.connection?.labelProvider ?? "cloud-provider"}`,
                            ),
                          })
                      : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              }
              action={
                <>
                  {workspace.state === "unavailable" && (
                    // The main fix when a drive letter or mount path changed.
                    <Button
                      variant="primary"
                      size="sm"
                      disabled={state.readOnly}
                      onClick={() => void changeFolder(workspace.id)}
                    >
                      {tw("changeFolder")}
                    </Button>
                  )}
                  <Button
                    variant="outline"
                    size="sm"
                    aria-label={tw("editNamed", { name: workspace.name })}
                    disabled={state.readOnly}
                    onClick={() => openEditDialog(workspace.id)}
                  >
                    {tw("edit")}
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={workspace.state === "unavailable"}
                    onClick={() => openFolder(workspace.id)}
                  >
                    {tw("showFolder")}
                  </Button>
                  {!isActive && count > 1 && !state.readOnly && (
                    <Button variant="ghost" size="sm" onClick={() => setRemoving(workspace)}>
                      {tw("removeFromList")}
                    </Button>
                  )}
                </>
              }
            />
          );
        })}
        {/* Checks the active workspace's folder (NIW2-561). */}
        <Row
          icon={<FolderSync size={16} />}
          label={t("reconcileLabel")}
          description={t("reconcileDescription")}
          action={
            <Button variant="outline" size="sm" onClick={openReconcileDialog}>
              {t("reconcileButton")}
            </Button>
          }
        />
      </Section>
      {providerNamed &&
        (state?.workspaces.some((workspace) => workspace.sync !== null) ?? false) && (
          <Section ui={uiArea("settingsWorkspaces.connections")} title={tCloud("connections")}>
            {state?.workspaces
              .filter((workspace) => workspace.sync !== null)
              .map((workspace) => (
                <Row
                  key={workspace.id}
                  label={workspace.name}
                  description={tCloud(
                    workspace.connection ? "cloudFolderFeatures" : "cloudFolderRootUnknown",
                  )}
                  action={
                    <Toggle
                      aria-label={`${tCloud("cloudFolderFeatures")} — ${workspace.name}`}
                      checked={workspace.connection?.cloudFolderFeatures ?? false}
                      disabled={state.readOnly || !workspace.connection}
                      onChange={(checked) => {
                        void window.electronAPI.workspaces
                          .edit({ id: workspace.id, cloudFolderFeatures: checked })
                          .then((result) => {
                            if (!result.ok) showToast({ message: tCloud("cloudFolderSaveFailed") });
                          })
                          .catch(() => showToast({ message: tCloud("cloudFolderSaveFailed") }));
                      }}
                    />
                  }
                />
              ))}
          </Section>
        )}
      {directoryOn && auth.resolved && (directoryRows.length > 0 || signedIn) && (
        <Section ui={uiArea("settingsWorkspaces.directory")} title={tDirectory("sectionTitle")}>
          <p className={styles.rowNote}>{tDirectory("switchDescription")}</p>
          {directoryRows.map((workspace) => (
            <WorkspaceDirectoryRow
              key={workspace.id}
              workspace={workspace}
              // The directory is per account: another account's cached flag reads as off.
              published={
                workspace.published === true && (!signedIn || workspace.publishedBy === userId)
              }
              signedIn={signedIn}
              readOnly={state?.readOnly ?? false}
            />
          ))}
          {signedIn && (
            <div {...uiArea("settingsWorkspaces.directoryName")}>
              <InstallationLabelField />
            </div>
          )}
        </Section>
      )}
      <div className={styles.workspacesActions}>
        <Button
          variant="outline"
          size="sm"
          disabled={state?.readOnly}
          onClick={() => openCreateDialog()}
        >
          {tw("addAction")}
        </Button>
        {directoryOn && signedIn && hasOpenable(openList.list) && (
          <span {...uiArea("settingsWorkspaces.openFromDirectory")}>
            <Button
              variant="outline"
              size="sm"
              disabled={state?.readOnly}
              onClick={() => {
                setOpeningFromDirectory(true);
                void openList.refresh();
              }}
            >
              {tDirectory("menuItem")}
            </Button>
          </span>
        )}
      </div>
      {openingFromDirectory && (
        <OpenDirectoryDialog
          list={openList.list}
          refresh={openList.refresh}
          onClose={() => {
            setOpeningFromDirectory(false);
            // An open or a remove changed what is offered: the entry point re-reads the list.
            void openList.refresh();
          }}
        />
      )}
      {removing && (
        <ModalOverlay onCancel={() => setRemoving(null)} labelledBy="remove-workspace-title">
          <ModalTitle id="remove-workspace-title">
            {tw("removeConfirmTitle", { name: removing.name })}
          </ModalTitle>
          <ModalText>{tw("removeConfirmBody")}</ModalText>
          <ModalActions>
            <ModalButton variant="ghost" onClick={() => setRemoving(null)}>
              {tc("cancel")}
            </ModalButton>
            <ModalButton
              variant="danger"
              onClick={() => {
                const id = removing.id;
                setRemoving(null);
                void remove(id);
              }}
            >
              {tw("removeConfirm")}
            </ModalButton>
          </ModalActions>
        </ModalOverlay>
      )}
    </SettingsPanel>
  );
}

export function AppSettingsPage(): React.JSX.Element {
  const t = useTranslations("settings");
  const tUpdates = useTranslations("updates");
  const { open: openOnboarding } = useOnboarding();
  const { settings, update } = useAppSettings();
  return (
    <SettingsPanel
      ui={uiArea("settingsApp.page")}
      title={t("app")}
      subtitle={t("appDescription")}
      scope="global"
    >
      <AdminModeSettings />
      <Section ui={uiArea("settingsApp.app")} title={t("app")}>
        {/* The Dock and its activation policy exist only on macOS; on Windows the
            toggle would change nothing, so it is not shown at all. */}
        {!isWindowsHost() && (
          <Row
            label={t("showInDock")}
            description={t("showInDockDescription")}
            action={
              <Toggle
                checked={settings?.showInDock ?? true}
                onChange={(checked) => void update({ showInDock: checked })}
              />
            }
          />
        )}
        <Row
          label={t("onboarding")}
          description={t("onboardingDescription")}
          action={
            <Button variant="outline" size="sm" onClick={openOnboarding}>
              {t("replay")}
            </Button>
          }
        />
      </Section>
      <ServerSettings />
      <Section ui={uiArea("settingsApp.privacy")} title={t("privacy")}>
        <DiagnosticsSettings />
      </Section>
      <Section ui={uiArea("settingsApp.updates")} title={tUpdates("updates")}>
        <UpdateSettings />
      </Section>
    </SettingsPanel>
  );
}

/** Screenshots — its own page in the settings nav, right under Recording. */
export function ScreenshotsSettingsPage(): React.JSX.Element {
  const t = useTranslations("settings");
  return (
    <SettingsPanel
      ui={uiArea("settingsScreenshots.page")}
      title={t("screenshots")}
      subtitle={t("screenshotsDescription")}
      scope="workspace"
      keys={["screenshotCopy"]}
    >
      <Section ui={uiArea("settingsScreenshots.options")} title={t("screenshots")}>
        <ScreenshotAfterCaptureSettings />
        <ScreenshotCopySettings />
      </Section>
      <p className={styles.sectionNote}>{t("screenshotQuietNote")}</p>
    </SettingsPanel>
  );
}

/**
 * Transcription — the speech model for local transcription. On a machine that cannot run the
 * engine the page stays reachable and says why (the model offer reads `unavailable`).
 */
export function TranscriptionSettingsPage(): React.JSX.Element {
  const t = useTranslations("settings");
  const tt = useTranslations("transcription");
  const { status } = useTranscriptionStatus();
  const { settings, update } = useAppSettings();
  return (
    <SettingsPanel
      ui={uiArea("settingsTranscription.page")}
      title={t("transcription")}
      subtitle={t("transcriptionDescription")}
      scope="global"
    >
      {status?.availability.status === "available" && (
        <Section ui={uiArea("settingsTranscription.autoTranscribe")} title={tt("autoSection")}>
          <Row
            label={tt("autoTranscribe")}
            description={tt("autoTranscribeDescription")}
            action={
              <Toggle
                aria-label={tt("autoTranscribe")}
                checked={settings?.autoTranscribeRecordings ?? true}
                onChange={(checked) => void update({ autoTranscribeRecordings: checked })}
              />
            }
          />
        </Section>
      )}
      <Section title={tt("modelSection")}>
        <TranscriptionSettings />
      </Section>
    </SettingsPanel>
  );
}

/** Dev-only overrides. Routed only when `import.meta.env.DEV`; copy is intentionally not localized. */
export function DeveloperSettingsPage(): React.JSX.Element {
  const [updateScenario, setUpdateScenario] = React.useState(() => readDevUpdateScenarioKey());
  const storageSim = useStorageSimulator();
  return (
    <SettingsPanel
      title="Developer"
      subtitle="Dev-only overrides. Stripped from production builds."
    >
      <DeveloperFlagsSection />
      <Section title="Updater simulator">
        <Row
          label="Force an update state"
          description="The updater is inert in an unpackaged app — this drives the real UI instead"
          action={
            <Select
              value={updateScenario}
              onChange={(value) => {
                setUpdateScenario(value);
                writeDevUpdateScenario(value);
              }}
              options={DEV_UPDATE_SCENARIOS.map(({ key }) => ({
                value: key,
                label: key,
              }))}
            />
          }
        />
      </Section>
      <Section title="Cloud simulator">
        <Row
          label="Account"
          description="Forces the session state the Cloud page shows"
          action={
            <Select
              value={storageSim.account}
              options={SIM_ACCOUNTS.map((value) => ({ value, label: value }))}
              onChange={(value) => writeStorageSimulator({ account: value as SimAccount })}
            />
          }
        />
        <Row
          label="Capacity"
          description="Forces each capacity query state with fake numbers"
          action={
            <Select
              value={storageSim.capacity}
              options={SIM_CAPACITIES.map((value) => ({ value, label: value }))}
              onChange={(value) => writeStorageSimulator({ capacity: value as SimCapacity })}
            />
          }
        />
        <Row
          label="Transfers"
          description="Forces one fake transfer on the first Library item"
          action={
            <Select
              value={storageSim.transfers}
              options={SIM_TRANSFERS.map((value) => ({ value, label: value }))}
              onChange={(value) => writeStorageSimulator({ transfers: value as SimTransfers })}
            />
          }
        />
      </Section>
    </SettingsPanel>
  );
}
