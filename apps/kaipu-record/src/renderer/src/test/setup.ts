import { stubOnFlagOverridesChanged } from "./flag-overrides-stub";
import "@testing-library/jest-dom/vitest";
import { afterEach, vi } from "vitest";
import { cleanup, configure } from "@testing-library/react";

// Testing Library's default `findBy*` timeout is 1000 ms, which is this suite's
// own CPU budget rather than a property of the product: under `turbo run test`
// the renderer's 194 files compete with every other package's suite, and the
// editor's heaviest assertions landed at 1016 ms and 1106 ms — failing by
// milliseconds while passing in isolation. A slow machine or one more parallel
// task should not read as a broken editor.
//
// It must stay WELL BELOW vitest's `testTimeout` (20 s, in vitest.config.ts):
// set to the same value, a waiting `findBy*` eats the whole test budget and the
// run dies with "Test timed out" instead of Testing Library's own message
// naming the element it could not find — the useful error replaced by a
// useless one.
//
// 10 s is deliberately generous rather than "a bit more than last time". These
// assertions were observed at 1016 ms, 1106 ms and 3199 ms on the same machine,
// depending only on what else turbo was running; a ceiling that tracks the
// worst observed value just gets raised again on a busier day. It costs nothing
// when the element shows up, which is every passing run.
configure({ asyncUtilTimeout: 10_000 });

// Component tests render without the <I18nProvider>, so stub the i18n hooks and
// pass children through. `useTranslations` resolves keys against the real English
// catalog using the real translator (including rich links); unknown keys fall back to the
// namespaced key. Config helpers stay real.
vi.mock("@kaipu/i18n", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@kaipu/i18n")>();
  const { default: en } = await import("@kaipu/i18n/messages/en");
  return {
    ...actual,
    I18nProvider: ({ children }: { children: unknown }) => children,
    useTranslations: (namespace?: keyof typeof en) =>
      actual.createTranslator({
        locale: "en",
        messages: en,
        namespace,
        getMessageFallback: ({ namespace, key }) => (namespace ? `${namespace}.${key}` : key),
      }),
    useLocale: () => "en",
    useSetLocale: () => () => {},
  };
});
import { DEFAULT_SERVER_CONTEXT } from "../../../shared/server-context";
import { STUB_SETTINGS } from "./stub-settings";
import { resetSettingsStoreForTests } from "../features/settings/settings-store";

// jsdom has no ResizeObserver; components that observe their size (the annotation
// layer) need a no-op so they can render under test.
if (!("ResizeObserver" in globalThis)) {
  globalThis.ResizeObserver = class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  } as unknown as typeof ResizeObserver;
}

// Vitest does not expose `afterEach` as a global (globals: false), so
// React Testing Library's automatic cleanup never registers. Do it here
// to unmount rendered trees between tests.
afterEach(() => {
  cleanup();
  // The window's settings store is module state: one test's value or listeners must not reach
  // the next one.
  resetSettingsStoreForTests();
});

// jsdom's `document.hasFocus()` is false until something is focused; a real window has focus.
// Tests of the unfocused case spy on it.
document.hasFocus = () => true;

// Minimal `window.electronAPI` stub so renderer code that talks to the preload
// bridge (e.g. usePermissions) works under jsdom. Individual tests can override.
window.electronAPI = {
  nativeCapture: {
    capability: async () => ({ transportAvailable: false, recordingReady: false, reason: "test" }),
    open: async () => {
      throw new Error("Native transport unavailable");
    },
    next: async () => null,
    begin: async () => {},
    pause: async () => {},
    resume: async () => {},
    stop: async () => {},
    cancel: async () => {},
  },
  server: DEFAULT_SERVER_CONTEXT,
  servers: {
    list: async () => [],
    check: async () => ({ ok: false, reason: "no-connection" }),
    add: async () => ({ ok: false, reason: "no-connection" }),
    switchTo: async () => true,
    remove: async () => true,
    reachable: async () => true,
  },
  flagOverrides: {},
  // Main has not answered: the launch set stays in force unless a test pushes a change.
  getFlagOverrides: () => new Promise(() => {}),
  setFlagOverride: async () => ({}),
  onFlagOverridesChanged: stubOnFlagOverridesChanged,
  opsFlags: {},
  adminMode: false,
  getAdminModeState: async () => ({
    isAdmin: false,
    adminModeSetting: false,
    effective: false,
    restartPending: false,
  }),
  setAdminMode: async () => ({
    isAdmin: false,
    adminModeSetting: false,
    effective: false,
    restartPending: false,
  }),
  relaunchApp: async () => {},
  onAdminModeChanged: () => () => {},
  platform: "darwin",
  getAppVersion: async () => "1.0.0",
  notifyReady: () => {},
  getUpdateStatus: async () => ({ state: "idle" }),
  checkForUpdates: async () => ({ state: "idle" }) as const,
  onUpdateStatus: () => () => {},
  installUpdate: () => {},
  getSettings: async () => STUB_SETTINGS,
  updateSettings: async () => STUB_SETTINGS,
  onSettingsChanged: () => () => {},
  getScreenSources: async () => [],
  resizeCapturePanel: () => {},
  openMainWindow: () => {},
  openCaptureSetup: () => {},
  checkPermissions: async () => ({ screen: true, microphone: true, camera: true }),
  requestPermission: async () => true,
  getAccessibilityStatus: async () => "not-required" as const,
  requestAccessibility: async () => "not-required" as const,
  openSystemSettings: async () => {},
  getCameraAccessStatus: async () => "granted" as const,
  previewCameraBubbleSize: async (size: number) => size,
  beginCameraBubbleMove: () => {},
  moveCameraBubble: () => {},
  listLocalRecordings: async () => [],
  // Echoes the title back with the file untouched; tests that care about the move override it.
  renameLocalRecording: async (id, assetId, title) => ({
    file: "unchanged" as const,
    recording: {
      id,
      assetId,
      kind: "recording" as const,
      title,
      filePath: `/vault/${id}.mp4`,
      createdAt: 0,
      sizeBytes: 0,
      durationSeconds: 0,
      derivedFromAssetId: null,
      sourceVideoAssetId: null,
      sourceTimeSeconds: null,
      contentSha256: null,
    },
  }),
  markOpenedInEditor: async () => {},
  setFavorite: async () => {},
  // Screenshot fixtures name a local item's identity `a-<id>`: return the live id, as main does.
  acquireEditorSession: async (assetId) =>
    typeof assetId === "string" ? assetId.replace(/^a-/, "") : null,
  closeEditorSession: () => {},
  listTags: async () => [],
  createTag: async (name) => ({
    id: `tag-${name}`,
    name,
    slug: name.toLowerCase(),
    color: "rose",
    count: 0,
  }),
  renameTag: async () => {},
  recolorTag: async () => {},
  deleteTag: async () => undefined,
  setItemTags: async (_itemId, tagIds) => [...tagIds],
  backfillLocalRecordingMeta: async () => null,
  writeWebcamThumbnail: async () => null,
  deleteLocalRecording: async () => {},
  listTrash: async () => [],
  trashLocalRecordings: async (items) =>
    items.map((item) => ({
      id: item.id,
      assetId: item.assetId,
      ok: false,
      reason: "not-found" as const,
    })),
  restoreTrashEntries: async () => [],
  deleteTrashEntry: async () => ({ ok: false, reason: "not-found" as const }),
  emptyTrash: async () => ({ deleted: 0, skipped: 0 }),
  revealLocalRecording: async () => {},
  openLocalRecording: async () => {},
  localRecordingPath: async () => null,
  gifSave: async () => {
    throw new Error("gifSave not stubbed in this test");
  },
  startFileDrag: () => {},
  importVideos: async () => ({ imported: [], failed: [], canceled: true }),
  importVideoFiles: async () => ({ imported: [], failed: [], canceled: false }),
  pathForFile: () => "",
  setExportActive: () => {},
  beginExport: async () => {},
  onExportCommand: () => () => {},
  settingsScope: {
    getScoped: async (scope) => ({
      scope,
      all: STUB_SETTINGS,
      overrides: {},
      effective: STUB_SETTINGS,
      folder: "none",
      pending: null,
      folderSha256: null,
      overriddenIn: {},
    }),
    setOverride: async () => ({ ok: true, settings: STUB_SETTINGS }),
    resetOverrides: async () => ({ ok: true, settings: STUB_SETTINGS }),
    copyToAll: async () => ({ ok: true, settings: STUB_SETTINGS, keptOwn: [] }),
    resolvePending: async () => ({ ok: true, settings: STUB_SETTINGS }),
  },
  workspaceDirectory: {
    setFlag: () => Promise.resolve(),
    publish: () => Promise.resolve({ ok: true }),
    unpublish: () => Promise.resolve({ ok: true }),
    getInstallationLabel: () => Promise.resolve("Linux PC"),
    setInstallationLabel: (label: string) => Promise.resolve(label),
    listForOpening: () => Promise.resolve({ ok: true, rows: [] }),
    openFromDirectory: () => Promise.resolve({ ok: true }),
    removeFromAccount: () => Promise.resolve({ ok: true }),
  },
  workspaces: {
    activeId: () => null,
    list: async () => ({
      activeId: "ws-default",
      generation: 1,
      hintDismissed: true,
      busy: null,
      readOnly: false,
      workspaces: [
        {
          id: "ws-default",
          name: "Default workspace",
          color: "rose",
          initials: "DW",
          path: "/tmp/vault",
          volume: null,
          state: "available",
          itemCount: 0,
          device: "1",
          sync: null,
        },
      ],
    }),
    add: async () => ({ ok: false, reason: "cancelled" }),
    create: async () => ({ ok: false, reason: "not-writable" }),
    checkLocation: async () => ({ path: null, state: "parent-missing" }),
    edit: async () => ({ ok: false, reason: "unknown" }),
    relocate: async () => ({ ok: false, reason: "cancelled" }),
    switch: async () => ({ ok: true }),
    remove: async () => ({ ok: true }),
    openFolder: async () => {},
    dismissHint: async () => {},
    moveItems: async (request) => ({
      targetId: request.targetId,
      moved: [],
      failed: [],
      skipped: [],
    }),
    cancelMove: async () => {},
    onMoveProgress: () => () => {},
    onChanged: () => () => {},
    onPrepare: () => () => {},
  },
  getStorageUsage: async () => ({ kind: "signed-out" }),
  onLibraryChanged: () => () => {},
  reconcileScan: async () => ({ status: "ok", findings: [], fixableCount: 0, listedSignature: "" }),
  reconcileFix: async () => ({ status: "cancelled" }),
  startEvictedDownload: async () => {},
  cancelEvictedDownload: async () => {},
  evictedDownloadStatus: async () => ({ state: "idle" }),
  onEvictedDownload: () => () => {},
  reconcileCancel: async () => {},
  onReconcileProgress: () => () => {},
  onLibraryMaintenanceEnded: () => () => {},
  onCloseFlush: () => () => {},
  listLibraryItems: async () => ({ items: [], vaultError: null, catalogVerifiedAt: null }),
  refreshCloudCatalog: async () => ({ ok: false, reason: "signed-out" }),
  removeLocalCopy: async () => ({ ok: false, reason: "not-found" }),
  recordingCreate: async () => ({ tempPath: "/tmp/session" }),
  recordingWrite: () => {},
  recordingFinalize: async () => {
    throw new Error("not implemented in test stub");
  },
  recordingAbort: async () => {},
  recordingStat: async () => 0,
  recordingWebcamEnded: async () => {},
  recordingWebcamTrackSupported: async () => true,
  recordingReportTick: () => {},
  recordingReportMicLevels: () => {},
  getMicLevelsListening: async () => false,
  onMicLevelsListening: () => () => {},
  subscribeMicLevels: () => () => {},
  recordingStart: () => {},
  recordingHideMainWindow: async () => false,
  recordingStop: () => {},
  cursorTrackStart: async () => ({ enabled: false }),
  cursorClockNow: async () => 0,
  cursorTrackAnchor: () => {},
  cursorTrackPause: () => {},
  cursorTrackResume: () => {},
  onRecordingCommand: () => () => {},
  onControlTick: () => () => {},
  controlCommand: () => {},
  getRecordingState: async () => ({ active: false, status: "recording", elapsedSeconds: 0 }),
  onRecordingState: () => () => {},
  getRecordingSettings: async () => ({
    selectedSource: null,
    selectedMicrophone: null,
    isMicrophoneEnabled: true,
    isSystemAudioEnabled: false,
    isCameraEnabled: false,
    area: null,
  }),
  updateRecordingSettings: () => {},
  onRecordingSettingsChanged: () => () => {},
  requestStartRecording: () => {},
  onRequestStartRecording: () => () => {},
  requestChooseSource: () => {},
  onRequestChooseSource: () => () => {},
  requestCaptureScreenshot: () => {},
  requestRecordSelector: () => {},
  reportRecorderPhase: () => {},
  waitForCountdownVisible: async () => {},
  reportRecordTiming: () => {},
  onRecordingShadeState: () => () => {},
  getShortcutStatus: async () => ({
    startRecording: true,
    bringToFront: true,
    captureScreenshot: true,
    captureWindow: true,
    captureInstant: true,
  }),
  suspendShortcuts: () => {},
  resumeShortcuts: () => {},
  onShortcutFired: () => () => {},
  reportException: () => {},
  captureScreenshot: async () => ({ kind: "cancelled" }),
  screenshotSupportedModes: async () => ["frame", "window", "screen"],
  revealAfterCapture: () => {},
  reportCaptureWhileRecording: () => {},
  reportImageText: () => {},
  reportCloudUploads: () => {},
  reportLibrarySweep: () => {},
  beginSweep: async () => ({ ok: true as const, finalized: 0 }),
  applySweep: async () => ({
    batchId: "00000000-0000-4000-8000-000000000000",
    applied: [],
    failed: [],
  }),
  undoSweep: async () => ({
    ok: true as const,
    batchId: "00000000-0000-4000-8000-000000000000",
    restored: [],
    failed: [],
  }),
  finalizeSweep: async () => ({ ok: true as const, purged: [] }),
  hashSweepCandidates: async () => ({ ok: true as const, hashes: [], cancelled: false }),
  cancelSweepHashes: async () => {},
  subscribeTransfers: async () => ({ ok: true, transfers: [] }),
  enqueueUpload: async () => ({ ok: false, reason: "flag-off" }),
  enqueueDownload: async () => ({ ok: false, reason: "flag-off" }),
  cancelTransfer: async () => ({ ok: false, reason: "flag-off" }),
  retryTransfer: async () => ({ ok: false, reason: "flag-off" }),
  retryAllPendingTransfers: async () => ({ ok: false, reason: "flag-off" }),
  clearFinishedTransfers: async () => ({ ok: false, reason: "flag-off" }),
  onTransfersChanged: () => () => {},
  captureOverlay: {
    answer: () => {},
    hover: () => {},
    chooseFrameDisplay: () => {},
    setMode: () => {},
    setIntent: () => {},
    setCounting: () => {},
    reportFrame: () => {},
    openRecordSettings: () => {},
    onState: () => () => {},
    onReset: () => () => {},
    onHiddenAckRequest: () => () => {},
    hiddenAck: () => {},
    requestState: () => {},
  },
  captureToast: {
    onShow: () => () => {},
    ready: () => {},
    action: () => {},
    hover: () => {},
    onTimer: () => () => {},
  },
  // No floating window in tests unless one asks for it: the page keeps its in-app card.
  showRecordingReady: async () => false,
  recordingReadyCard: {
    onShow: () => () => {},
    ready: () => {},
    action: () => {},
    resize: () => {},
    hover: () => {},
    onTimer: () => () => {},
  },
  onRecordingReadyOpen: () => () => {},
  onOpenSavedScreenshot: () => () => {},
  onOpenQuietCapture: () => () => {},
  applyWindowPreset: () => {},
  setOnboardingWindowMode: () => {},
  copyImageToClipboard: async () => {},
  copyScreenshotById: async () => {},
  readScreenshotBytes: async () => new ArrayBuffer(0),
  readScreenshotCanvas: async () => null,
  statScreenshotCanvas: async () => null,
  recognizeScreenshotText: async () => ({ status: "unavailable" as const }),
  getTranscriptionStatus: async () => ({
    availability: { status: "unavailable" as const, reason: "unsupported-platform" as const },
    defaultModelId: "parakeet-tdt-0.6b-v3-int8",
    models: [],
    job: null,
  }),
  downloadTranscriptionModel: async () => ({ status: "cancelled" as const }),
  cancelTranscriptionModelDownload: async () => {},
  removeTranscriptionModel: async () => {},
  onTranscriptionModelProgress: () => () => {},
  beginTranscription: async () => ({ status: "refused" as const, reason: "unavailable" as const }),
  sendTranscriptionAudio: async () => {},
  endTranscriptionAudio: async () => {},
  failTranscriptionAudio: async () => {},
  cancelTranscription: async () => {},
  onTranscriptionJobProgress: () => () => {},
  readTranscript: async () => ({ status: "none" as const }),
  checkTranscriptFreshness: async () => ({
    verdict: "fresh" as const,
    autoRetranscribe: false,
  }),
  saveTextFile: async () => ({ status: "cancelled" as const }),
  readClipboardImage: async () => null,
  peekClipboardImage: async () => null,
  saveScreenshot: async () => {
    throw new Error("not implemented in test stub");
  },
  exportScreenshotFile: async () => null,
  onCaptureScreenshotHotkey: () => () => {},
  saveVideoEditSession: async () => {},
  loadVideoEditSession: async () => null,
  loadCursorTrack: async () => null,
  getAuthStatus: async () => ({ kind: "signed-out" }),
  beginBrowserSignIn: async () => ({ ok: true }),
  cancelBrowserSignIn: async () => {},
  submitSignInCode: async () => ({ ok: true, status: { kind: "signed-out" } }),
  getSignInOptions: async () => ({ google: true, emailPassword: true, forgotPasswordUrl: null }),
  signInWithEmail: async () => ({ ok: true, status: { kind: "signed-out" } }),
  onBrowserSignInFailed: () => () => {},
  signOut: async () => {},
  resendVerificationEmail: async () => ({ ok: true, sentAt: Date.now() }),
  onAuthStatusChanged: () => () => {},
};
