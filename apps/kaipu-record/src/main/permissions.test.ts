import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { handlers, systemPreferences, shell, desktopCapturer } = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
  systemPreferences: {
    getMediaAccessStatus: vi.fn(),
    askForMediaAccess: vi.fn(),
    isTrustedAccessibilityClient: vi.fn(),
  },
  shell: { openExternal: vi.fn() },
  desktopCapturer: { getSources: vi.fn() },
}));

vi.mock("electron", () => ({
  ipcMain: { handle: (channel: string, fn: never) => handlers.set(channel, fn) },
  systemPreferences,
  shell,
  desktopCapturer,
}));

import { IPC_CHANNELS } from "@shared/types/ipc";
import { registerPermissionHandlers } from "./permissions";

const realPlatform = process.platform;
const setPlatform = (platform: NodeJS.Platform) =>
  Object.defineProperty(process, "platform", { value: platform });
const call = (channel: string, ...args: unknown[]) => handlers.get(channel)?.({}, ...args);

registerPermissionHandlers();

describe("main permission handlers", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    delete process.env.KAIPU_DISABLE_SCREEN_CAPTURE;
  });
  afterEach(() => setPlatform(realPlatform));

  describe("on linux", () => {
    beforeEach(() => setPlatform("linux"));

    it("reads everything as granted without asking the OS", async () => {
      expect(await call(IPC_CHANNELS.checkPermissions)).toEqual({
        screen: true,
        microphone: true,
        camera: true,
      });
      expect(call(IPC_CHANNELS.cameraAccessStatus)).toBe("granted");
      expect(systemPreferences.getMediaAccessStatus).not.toHaveBeenCalled();
    });

    it("needs no accessibility permission and never opens System Settings for it", async () => {
      expect(call(IPC_CHANNELS.accessibilityStatus)).toBe("not-required");
      expect(await call(IPC_CHANNELS.accessibilityRequest)).toBe("not-required");
      expect(systemPreferences.isTrustedAccessibilityClient).not.toHaveBeenCalled();
      expect(shell.openExternal).not.toHaveBeenCalled();
    });
  });

  describe("on windows", () => {
    beforeEach(() => setPlatform("win32"));

    it("never gates screen capture but reads mic and camera from the OS", async () => {
      systemPreferences.getMediaAccessStatus.mockImplementation((kind: string) =>
        kind === "microphone" ? "granted" : "denied",
      );
      expect(await call(IPC_CHANNELS.checkPermissions)).toEqual({
        screen: true,
        microphone: true,
        camera: false,
      });
    });

    it("deep-links the ms-settings pane for a denied mic and re-reads the status", async () => {
      systemPreferences.getMediaAccessStatus
        .mockReturnValueOnce("denied")
        .mockReturnValueOnce("granted");

      expect(await call(IPC_CHANNELS.requestPermission, "microphone")).toBe(true);

      expect(systemPreferences.askForMediaAccess).not.toHaveBeenCalled();
      expect(shell.openExternal).toHaveBeenCalledWith("ms-settings:privacy-microphone");
    });

    it("has no settings pane for screen capture", async () => {
      await call(IPC_CHANNELS.openSystemSettings, "screen");
      expect(shell.openExternal).not.toHaveBeenCalled();
    });

    it("needs no accessibility permission", () => {
      expect(call(IPC_CHANNELS.accessibilityStatus)).toBe("not-required");
    });
  });

  describe("on macOS", () => {
    beforeEach(() => setPlatform("darwin"));

    it("maps the OS status of each kind to a boolean", async () => {
      const status: Record<string, string> = {
        screen: "granted",
        microphone: "denied",
        camera: "not-determined",
      };
      systemPreferences.getMediaAccessStatus.mockImplementation((kind: string) => status[kind]);
      expect(await call(IPC_CHANNELS.checkPermissions)).toEqual({
        screen: true,
        microphone: false,
        camera: false,
      });
    });

    it("blocks (not grants) a kind the OS cannot report", async () => {
      systemPreferences.getMediaAccessStatus.mockImplementation(() => {
        throw new Error("unsupported");
      });
      expect(await call(IPC_CHANNELS.checkPermissions)).toEqual({
        screen: false,
        microphone: false,
        camera: false,
      });
    });

    it.each([
      ["granted", "granted"],
      ["denied", "blocked"],
      ["restricted", "blocked"],
      ["not-determined", "unknown"],
    ])("reports camera %s as %s", (osStatus, expected) => {
      systemPreferences.getMediaAccessStatus.mockReturnValue(osStatus);
      expect(call(IPC_CHANNELS.cameraAccessStatus)).toBe(expected);
    });

    it("reports camera as unknown when the OS call throws", () => {
      systemPreferences.getMediaAccessStatus.mockImplementation(() => {
        throw new Error("boom");
      });
      expect(call(IPC_CHANNELS.cameraAccessStatus)).toBe("unknown");
    });

    it("answers a granted kind without prompting or opening settings", async () => {
      systemPreferences.getMediaAccessStatus.mockReturnValue("granted");
      expect(await call(IPC_CHANNELS.requestPermission, "camera")).toBe(true);
      expect(systemPreferences.askForMediaAccess).not.toHaveBeenCalled();
      expect(shell.openExternal).not.toHaveBeenCalled();
    });

    it("shows the native prompt for an undecided microphone and skips settings when granted", async () => {
      systemPreferences.getMediaAccessStatus.mockReturnValue("not-determined");
      systemPreferences.askForMediaAccess.mockResolvedValue(true);

      expect(await call(IPC_CHANNELS.requestPermission, "microphone")).toBe(true);

      expect(systemPreferences.askForMediaAccess).toHaveBeenCalledWith("microphone");
      expect(shell.openExternal).not.toHaveBeenCalled();
    });

    it("falls back to the settings pane when the prompt is declined", async () => {
      systemPreferences.getMediaAccessStatus.mockReturnValue("not-determined");
      systemPreferences.askForMediaAccess.mockResolvedValue(false);

      expect(await call(IPC_CHANNELS.requestPermission, "camera")).toBe(false);

      expect(shell.openExternal).toHaveBeenCalledWith(
        "x-apple.systempreferences:com.apple.preference.security?Privacy_Camera",
      );
    });

    it("does not prompt again for an already denied microphone, only opens settings", async () => {
      systemPreferences.getMediaAccessStatus.mockReturnValue("denied");

      expect(await call(IPC_CHANNELS.requestPermission, "microphone")).toBe(false);

      expect(systemPreferences.askForMediaAccess).not.toHaveBeenCalled();
      expect(shell.openExternal).toHaveBeenCalledWith(
        "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone",
      );
    });

    it("nudges screen recording with a 1x1 enumeration, then opens the pane if still denied", async () => {
      systemPreferences.getMediaAccessStatus.mockReturnValue("not-determined");

      expect(await call(IPC_CHANNELS.requestPermission, "screen")).toBe(false);

      expect(desktopCapturer.getSources).toHaveBeenCalledWith({
        types: ["screen"],
        thumbnailSize: { width: 1, height: 1 },
      });
      expect(shell.openExternal).toHaveBeenCalledWith(
        "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
      );
    });

    it("returns false when escalating to the OS throws", async () => {
      systemPreferences.getMediaAccessStatus.mockReturnValue("denied");
      shell.openExternal.mockRejectedValue(new Error("no handler"));
      expect(await call(IPC_CHANNELS.requestPermission, "camera")).toBe(false);
    });

    it("touches nothing in the OS when screen capture is disabled for tests", async () => {
      process.env.KAIPU_DISABLE_SCREEN_CAPTURE = "1";
      systemPreferences.getMediaAccessStatus.mockReturnValue("not-determined");

      expect(await call(IPC_CHANNELS.requestPermission, "screen")).toBe(false);

      expect(desktopCapturer.getSources).not.toHaveBeenCalled();
      expect(systemPreferences.askForMediaAccess).not.toHaveBeenCalled();
      expect(shell.openExternal).not.toHaveBeenCalled();
    });

    it("reports accessibility as granted or denied without prompting", () => {
      systemPreferences.isTrustedAccessibilityClient.mockReturnValue(false);
      expect(call(IPC_CHANNELS.accessibilityStatus)).toBe("denied");
      expect(systemPreferences.isTrustedAccessibilityClient).toHaveBeenCalledWith(false);

      systemPreferences.isTrustedAccessibilityClient.mockReturnValue(true);
      expect(call(IPC_CHANNELS.accessibilityStatus)).toBe("granted");
    });

    it("requests accessibility with the system prompt and opens the pane only when not trusted", async () => {
      systemPreferences.isTrustedAccessibilityClient.mockReturnValueOnce(true);
      expect(await call(IPC_CHANNELS.accessibilityRequest)).toBe("granted");
      expect(systemPreferences.isTrustedAccessibilityClient).toHaveBeenCalledWith(true);
      expect(shell.openExternal).not.toHaveBeenCalled();

      systemPreferences.isTrustedAccessibilityClient.mockReturnValue(false);
      expect(await call(IPC_CHANNELS.accessibilityRequest)).toBe("denied");
      expect(shell.openExternal).toHaveBeenCalledWith(
        "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
      );
    });
  });
});
