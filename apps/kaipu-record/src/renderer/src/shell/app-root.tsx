import React, { useEffect } from "react";
import { Outlet, matchPath, useLocation, useNavigate } from "react-router-dom";
import { subscribeRecordingComplete } from "@renderer/features/recording/recorder-store";
import {
  useVersionGate,
  VersionGateOverlay,
  VersionGateBanner,
} from "@renderer/features/version-gate";
import { useUpdateStatus, UpdateBanner } from "@renderer/features/updater";
import { useFlag } from "@renderer/features/analytics/use-flag";
import { useScreenshotCapture } from "@renderer/features/screenshots/use-screenshot-capture";
import { useCaptureToastHandOffs } from "@renderer/features/screenshots/toast/use-capture-toast-hand-offs";
import { useRecordingReadyHandOffs } from "@renderer/features/recording-ready/use-recording-ready-hand-offs";
import { StatusStackProvider } from "@renderer/features/status-cards/status-stack";
import { cancelVideoExport } from "@renderer/features/video-editor/export/export-runner";
import { useOptionalWorkspaces } from "@renderer/features/workspaces/workspaces-context";
import { useAutoTranscribeOnRecord } from "@renderer/features/transcription/use-auto-transcribe-on-record";
import { ROUTES } from "@shared/routes";
import { TitleBar } from "./title-bar";
import styles from "./app-root.module.css";

/**
 * Root layout route: everything that must stay mounted on EVERY route, whatever chrome
 * the route draws. AppShell (sidebar + status bar) and the full-window auth pages are
 * its children (see app/router.tsx), so a hotkey, a finishing recording or a version
 * gate keeps working while the user is on a page without the sidebar.
 */
export function AppRoot(): React.JSX.Element {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const gate = useVersionGate();
  const update = useUpdateStatus();
  const { capture } = useScreenshotCapture();
  // Main routes a capture shortcut during a take before the renderer sees it, and has no
  // PostHog client: it learns `capture-while-recording` from here.
  const captureWhileRecording = useFlag("capture-while-recording");
  useEffect(() => {
    window.electronAPI.reportCaptureWhileRecording(captureWhileRecording);
  }, [captureWhileRecording]);
  // Same for `image-text`: main warms up text recognition in the background when it is on.
  const imageText = useFlag("image-text");
  useEffect(() => {
    window.electronAPI.reportImageText(imageText);
  }, [imageText]);
  // Cloud transfers (features/cloud-transfers): main starts no queue while the flag is off.
  const cloudUploads = useFlag("cloud-uploads");
  useEffect(() => {
    window.electronAPI.reportCloudUploads(cloudUploads);
  }, [cloudUploads]);
  // Sweep (features/library-sweep): main refuses the Sweep session IPC while the flag is off.
  const librarySweep = useFlag("library-sweep");
  useEffect(() => {
    window.electronAPI.reportLibrarySweep(librarySweep);
  }, [librarySweep]);
  // Every switch remounts the pages (features/workspaces): no editor, list or filter of the old
  // workspace survives it. AppRoot itself stays, so the listeners below keep working.
  const epoch = useOptionalWorkspaces()?.epoch ?? 0;
  // The capture toast's Annotate / Open in Library land on the editor or the Library.
  useCaptureToastHandOffs();
  // The floating "Your video is ready" card's chips, Edit first and Open land here.
  useRecordingReadyHandOffs();

  // A global "start recording" (the hotkey or the Capture Panel) can arrive on any
  // route — the recorder lives on the Record page, so bring the user there and
  // flag an auto-start. The Record page reads the flag and starts.
  useEffect(
    () =>
      window.electronAPI.onRequestStartRecording((payload) => {
        // The overlay already counted down: carry it to the Record page, which starts at once.
        navigate(
          "/",
          payload?.countdownDone === true
            ? { state: { startAt: Date.now(), skipCountdown: true } }
            : { state: { startAt: Date.now() } },
        );
      }),
    [navigate],
  );

  // The Capture Panel's "Change" opens the screen picker, which lives on the Record
  // page — navigate there with an `openPicker` flag the Record page reads.
  useEffect(
    () =>
      window.electronAPI.onRequestChooseSource(({ startOnPick }) => {
        navigate("/", { state: { openPicker: Date.now(), startOnPick } });
      }),
    [navigate],
  );

  // Global ⌘⇧1 hotkey: main brings the window to front and broadcasts this event;
  // we run the region-capture flow here so navigation (useNavigate) is available.
  useEffect(
    () =>
      window.electronAPI.onCaptureScreenshotHotkey(
        ({ mode, intent }) => void capture(mode, intent),
      ),
    [capture],
  );

  // A recording finishing is reported by the module-singleton recorder store
  // (see recorder-store.ts), not by whichever page happens to be mounted — the
  // engine can outlive the Record page (navigation, screenshot detour, the
  // bringToFront rescue). Subscribing here, on a layout that never unmounts
  // across route changes, lands the navigation reliably every time.
  useEffect(
    () =>
      subscribeRecordingComplete((recording) =>
        // `fromRecording` lets the detail page tell a post-record vault race (the
        // item can momentarily lag the navigation) apart from a genuinely stale
        // URL — see use-missing-recording-recovery.
        navigate(`/library/${recording.assetId}`, { state: { fromRecording: true } }),
      ),
    [navigate],
  );

  // A finished recording starts its transcript on its own when a speech model is installed
  // (Settings → Transcription turns it off). Here, not on a page, for the same reason as above.
  useAutoTranscribeOnRecord();

  // Closing the window or quitting mid-export: main confirmed with the user and asks the
  // export to stop cleanly (its writer session aborted, no temp file left behind).
  useEffect(() => window.electronAPI.onExportCommand(() => cancelVideoExport()), []);

  // Signal main that our IPC listeners (above) are registered — LAST effect, so
  // it runs after them. Main defers window-triggered actions (start/capture/
  // source-picker sent to a freshly-created window) until this fires, so they're
  // never dropped by racing the listeners against the page's did-finish-load.
  useEffect(() => window.electronAPI.notifyReady(), []);

  return (
    <div className={styles.root}>
      {/* The window's own title bar, on every route: the OS draws its controls over it.
          Above the banners, so a banner never slides under the traffic lights. */}
      <TitleBar workspace={matchPath(ROUTES.signIn, pathname) === null} />
      {gate.kind === "soft" && (
        <VersionGateBanner message={gate.message} downloadUrl={gate.downloadUrl} />
      )}
      {update.state === "ready" && <UpdateBanner version={update.version} />}
      {/* The top-right status cards (a background export's progress, "Ready to share",
          a page's "Recording saved") live here, so they survive navigation. */}
      <StatusStackProvider>
        <Outlet key={epoch} />
      </StatusStackProvider>
      {gate.kind === "hard" && (
        <VersionGateOverlay message={gate.message} downloadUrl={gate.downloadUrl} />
      )}
    </div>
  );
}
