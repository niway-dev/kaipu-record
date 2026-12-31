import { beforeEach, describe, expect, it, vi } from "vitest";
import { IPC_CHANNELS } from "@shared/types/ipc";

const state = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
  handleCapture: vi.fn(async () => ({ kind: "saved" })),
  duringTake: undefined as undefined | (() => boolean),
}));

vi.mock("electron", () => ({
  app: { isReady: () => true },
  BrowserWindow: { getAllWindows: () => [] },
  clipboard: {},
  dialog: {},
  nativeImage: {},
  screen: { getAllDisplays: () => [], getCursorScreenPoint: () => ({ x: 0, y: 0 }) },
  ipcMain: {
    on: vi.fn(),
    handle: (channel: string, fn: (event: unknown, ...args: unknown[]) => unknown) => {
      state.handlers.set(channel, fn);
    },
  },
}));
vi.mock("./capture-handler", () => ({
  createCaptureHandler: (options: { duringTake: () => boolean }) => {
    state.duringTake = options.duringTake;
    return state.handleCapture;
  },
}));
vi.mock("./screenshot-capture", () => ({
  createScreenshotProvider: () => ({ supportedModes: () => [] }),
}));
vi.mock("./capture-overlay-windows", () => ({ CaptureOverlayWindows: vi.fn() }));
vi.mock("./window-lister", () => ({ createWindowLister: () => ({}) }));
vi.mock("./toast-after-capture", () => ({
  deferToastUntilAfterCapture: () => ({ windows: {}, onQuietCapture: vi.fn() }),
}));
vi.mock("../services/analytics.service", () => ({ captureMainEvent: vi.fn() }));
vi.mock("../infrastructure/settings-store", () => ({
  getAppSettings: () => ({}),
  onSettingsChanged: vi.fn(),
  updateAppSettings: vi.fn(),
}));
vi.mock("../library", () => ({
  currentVault: vi.fn(),
  scopedAdmitted: (_scope: string, fn: unknown) => fn,
  screenshotFilePath: vi.fn(),
}));
vi.mock("../workspaces", () => ({
  activeWorkspace: vi.fn(),
  refreshActiveWorkspaceSettings: vi.fn(async () => {}),
}));
vi.mock("../library/library-vault", () => ({ isPlainItemId: vi.fn() }));
vi.mock("../library/vault-activity", () => ({
  vaultActivity: { run: (_name: string, fn: () => unknown) => fn() },
}));
vi.mock("./screenshot-save", () => ({}));
vi.mock("./screenshot-canvas", () => ({}));
vi.mock("./screenshot-text", () => ({}));
vi.mock("./text-recognition-service", () => ({
  getTextRecognitionService: vi.fn(),
  reportImageTextFlag: vi.fn(),
}));
vi.mock("./capture-while-recording", () => ({
  captureWhileRecordingEnabled: vi.fn(() => true),
  setReportedCaptureWhileRecording: vi.fn(),
}));

const hooks = {} as never;

async function register(args: { inTake: boolean; allow?: () => boolean }) {
  const { registerScreenshotHandlers } = await import("./screenshot-ipc");
  const params = [hooks, undefined, undefined, () => args.inTake, undefined, undefined] as const;
  if (args.allow) registerScreenshotHandlers(...params, args.allow);
  else registerScreenshotHandlers(...params);
}

const capture = () =>
  state.handlers.get(IPC_CHANNELS.screenshotCapture)!({}, { mode: "screen" }) as Promise<unknown>;

describe("registerScreenshotHandlers during a take", () => {
  beforeEach(() => {
    state.handleCapture.mockClear();
  });

  it("refuses the panel's capture while the host disallows it (countdown, Starting… or Saving…)", async () => {
    await register({ inTake: true, allow: () => false });
    expect(await capture()).toEqual({ kind: "cancelled" });
    expect(state.handleCapture).not.toHaveBeenCalled();
    expect(state.duringTake!()).toBe(false);
  });

  it("captures over a recording or paused take when the host allows it", async () => {
    await register({ inTake: true, allow: () => true });
    expect(await capture()).toEqual({ kind: "saved" });
    expect(state.duringTake!()).toBe(true);
  });

  it("falls back on the flag alone when the host passes no probe", async () => {
    await register({ inTake: true });
    expect(await capture()).toEqual({ kind: "saved" });
    expect(state.duringTake!()).toBe(true);
  });
});
