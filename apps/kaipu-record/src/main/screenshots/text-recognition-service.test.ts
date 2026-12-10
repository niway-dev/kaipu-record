import { beforeEach, describe, expect, it, vi } from "vitest";

const setEnabled = vi.fn();

vi.mock("electron", () => ({ app: { isPackaged: false, getAppPath: () => "/tmp" } }));
vi.mock("./text-recognition", () => ({
  createTextRecognizer: () => ({}),
  textRecognitionHelperPath: () => "/tmp/helper",
}));
vi.mock("./text-recognition/warm-up", () => ({
  WARM_UP_IDLE_DELAY_MS: 0,
  fileHelperPresent: () => true,
  withWarmUpGate: (raw: unknown) => raw,
  TextRecognitionWarmUp: class {
    setEnabled = setEnabled;
    start = vi.fn();
  },
}));

// The service and its `lastReported` are module singletons: load a fresh copy per test, and the
// flag-overrides / admin-mode modules the service reads from the same fresh registry.
async function load() {
  const service = await import("./text-recognition-service");
  const overrides = await import("../flag-overrides");
  const admin = await import("../admin-mode");
  return { service, overrides, admin };
}

beforeEach(() => {
  vi.resetModules();
  vi.doUnmock("@shared/analytics");
  setEnabled.mockClear();
});

describe("resolveImageTextEnabled", () => {
  it("lets an override win over the reported flag, and the reported flag over the default", async () => {
    const { resolveImageTextEnabled } = (await load()).service;
    expect(resolveImageTextEnabled({ platform: "linux", override: false, reported: true })).toBe(
      false,
    );
    expect(resolveImageTextEnabled({ platform: "linux", override: true, reported: false })).toBe(
      true,
    );
    expect(
      resolveImageTextEnabled({
        platform: "linux",
        override: undefined,
        reported: true,
        adminMode: false,
      }),
    ).toBe(true);
    expect(
      resolveImageTextEnabled({
        platform: "linux",
        override: undefined,
        reported: false,
        adminMode: true,
      }),
    ).toBe(false);
  });

  it("uses the platform default, elevated by Admin mode, before the renderer reports", async () => {
    const { resolveImageTextEnabled } = (await load()).service;
    const base = { override: undefined, reported: null } as const;
    expect(resolveImageTextEnabled({ ...base, platform: "darwin" })).toBe(false);
    expect(resolveImageTextEnabled({ ...base, platform: "darwin", adminMode: true })).toBe(true);
    expect(resolveImageTextEnabled({ ...base, platform: "win32", adminMode: true })).toBe(true);
  });

  it("elevates Admin mode only where the flag is still a release flag", async () => {
    vi.doMock("@shared/analytics", async (importOriginal) => ({
      ...(await importOriginal<typeof import("@shared/analytics")>()),
      flagDefault: (_name: string, platform?: string) => platform === "darwin",
      isReleaseFlag: (_name: string, platform?: string) => platform !== "darwin",
    }));
    const { resolveImageTextEnabled } = (await load()).service;
    const base = { override: undefined, reported: null, adminMode: true } as const;
    expect(resolveImageTextEnabled({ ...base, platform: "darwin" })).toBe(true);
    expect(resolveImageTextEnabled({ ...base, platform: "linux" })).toBe(true);
    expect(resolveImageTextEnabled({ ...base, platform: "darwin", override: false })).toBe(false);
  });
});

describe("image-text warm-up state", () => {
  it("restores reported or default state when override is cleared", async () => {
    const { service, overrides } = await load();
    overrides.setActiveFlagOverrides({ "image-text": false });

    // The renderer reports true while a dev override of false is active: the override wins now...
    service.reportImageTextFlag(true);
    expect(setEnabled).toHaveBeenLastCalledWith(false);

    // ...but clearing it restores what the renderer reported.
    overrides.setActiveFlagOverrides({});
    service.applyImageTextOverride(undefined);
    expect(setEnabled).toHaveBeenLastCalledWith(true);
  });

  it("falls back to the platform default when nothing was reported", async () => {
    const { service, overrides } = await load();
    overrides.setActiveFlagOverrides({ "image-text": true });
    service.applyImageTextOverride(true);
    expect(setEnabled).toHaveBeenLastCalledWith(true);

    overrides.setActiveFlagOverrides({});
    service.applyImageTextOverride(undefined);
    expect(setEnabled).toHaveBeenLastCalledWith(false);
  });

  it("honors Admin mode at startup before the renderer reports", async () => {
    const { service, admin } = await load();
    admin.setLaunchAdminMode(true);
    service.startTextRecognitionWarmUp();
    expect(setEnabled).toHaveBeenLastCalledWith(true);
  });
});
