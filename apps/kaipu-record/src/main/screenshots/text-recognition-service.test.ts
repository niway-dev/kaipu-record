import { beforeEach, describe, expect, it, vi } from "vitest";

const setEnabled = vi.fn();
const killAll = vi.hoisted(() => vi.fn());
// The raw recognizer the service wraps, and the dependencies it hands the warm-up.
const rawRecognizer = vi.hoisted(() => ({ recognize: vi.fn() }));
const warmUpDeps = vi.hoisted(() => ({
  current: null as null | { scheduleIdle: (run: () => void) => void },
}));

vi.mock("electron", () => ({ app: { isPackaged: false, getAppPath: () => "/tmp" } }));
vi.mock("./text-recognition", () => ({
  createTextRecognizer: () => rawRecognizer,
  textRecognitionHelperPath: () => "/tmp/helper",
}));
vi.mock("./text-recognition/helper-process", () => ({
  killAllTextRecognitionHelpers: killAll,
}));
vi.mock("./text-recognition/warm-up", () => ({
  WARM_UP_IDLE_DELAY_MS: 0,
  fileHelperPresent: () => true,
  withWarmUpGate: (raw: unknown) => raw,
  TextRecognitionWarmUp: class {
    constructor(deps: { scheduleIdle: (run: () => void) => void }) {
      warmUpDeps.current = deps;
    }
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
  killAll.mockClear();
  rawRecognizer.recognize.mockReset();
  warmUpDeps.current = null;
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
    expect(resolveImageTextEnabled({ ...base, platform: "darwin" })).toBe(true);
    expect(resolveImageTextEnabled({ ...base, platform: "linux" })).toBe(false);
    expect(resolveImageTextEnabled({ ...base, platform: "linux", adminMode: true })).toBe(true);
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

    const plain = { override: undefined, reported: null, adminMode: false } as const;
    expect(resolveImageTextEnabled({ ...plain, platform: "darwin" })).toBe(true);
    expect(resolveImageTextEnabled({ ...plain, platform: "linux" })).toBe(false);
  });
});

describe("image-text warm-up state", () => {
  it("restores reported or default state when override is cleared", async () => {
    const { service, overrides } = await load();

    // The renderer reports the true value while nothing is pinned.
    service.reportImageTextFlag(true);
    expect(setEnabled).toHaveBeenLastCalledWith(true);

    overrides.setActiveFlagOverrides({ "image-text": false });
    service.applyImageTextOverride(false);
    expect(setEnabled).toHaveBeenLastCalledWith(false);

    // The renderer echoes the pinned value back (useFlag returns the post-override value).
    // That echo is not the true state and must not replace it.
    service.reportImageTextFlag(false);
    expect(setEnabled).toHaveBeenLastCalledWith(false);

    // Clearing the pin restores what the renderer reported before it.
    overrides.setActiveFlagOverrides({});
    service.applyImageTextOverride(undefined);
    expect(setEnabled).toHaveBeenLastCalledWith(true);
  });

  it("keeps the first echo of a pin held from launch, since nothing truer is known", async () => {
    const { service, overrides } = await load();
    overrides.setActiveFlagOverrides({ "image-text": true });
    service.reportImageTextFlag(true);

    // The renderer's value does not change when the pin clears, so it will not report again.
    overrides.setActiveFlagOverrides({});
    service.applyImageTextOverride(undefined);
    expect(setEnabled).toHaveBeenLastCalledWith(true);
  });

  it("falls back to the platform default when nothing was reported", async () => {
    const { service, overrides } = await load();
    overrides.setActiveFlagOverrides({ "image-text": true });
    service.applyImageTextOverride(true);
    expect(setEnabled).toHaveBeenLastCalledWith(true);

    // The service reads the platform at call time: pin it so the default is a literal.
    const platform = process.platform;
    Object.defineProperty(process, "platform", { value: "darwin" });
    try {
      overrides.setActiveFlagOverrides({});
      service.applyImageTextOverride(undefined);
      expect(setEnabled).toHaveBeenLastCalledWith(true);
    } finally {
      Object.defineProperty(process, "platform", { value: platform });
    }
  });

  it("honors Admin mode at startup before the renderer reports", async () => {
    const { service, admin } = await load();
    admin.setLaunchAdminMode(true);
    service.startTextRecognitionWarmUp();
    expect(setEnabled).toHaveBeenLastCalledWith(true);
  });
});

describe("recognition queue", () => {
  const png = new Uint8Array([1]);

  it("runs one recognition at a time, in arrival order", async () => {
    const { service } = await load();
    const releases: Array<() => void> = [];
    let running = 0;
    let peak = 0;
    const order: number[] = [];
    rawRecognizer.recognize.mockImplementation(
      (bytes: Uint8Array) =>
        new Promise((resolve) => {
          running += 1;
          peak = Math.max(peak, running);
          order.push(bytes[0]);
          releases.push(() => {
            running -= 1;
            resolve([]);
          });
        }),
    );
    const { recognizer } = service.getTextRecognitionService();
    const all = [1, 2, 3].map((n) => recognizer.recognize(new Uint8Array([n])));
    await vi.waitFor(() => expect(releases).toHaveLength(1));
    releases[0]();
    await vi.waitFor(() => expect(releases).toHaveLength(2));
    releases[1]();
    await vi.waitFor(() => expect(releases).toHaveLength(3));
    releases[2]();
    await Promise.all(all);
    expect(peak).toBe(1);
    expect(order).toEqual([1, 2, 3]);
  });

  it("a failed recognition does not block the ones behind it", async () => {
    const { service } = await load();
    rawRecognizer.recognize.mockRejectedValueOnce(new Error("boom")).mockResolvedValueOnce([]);
    const { recognizer } = service.getTextRecognitionService();
    const first = recognizer.recognize(png);
    const second = recognizer.recognize(png);
    await expect(first).rejects.toThrow("boom");
    await expect(second).resolves.toEqual([]);
  });
});

describe("shutdownTextRecognitionService", () => {
  it("starts no helper for a request queued before the quit", async () => {
    const { service } = await load();
    let release: () => void = () => {};
    rawRecognizer.recognize.mockImplementationOnce(
      () => new Promise((resolve) => (release = () => resolve("unavailable"))),
    );
    const { recognizer } = service.getTextRecognitionService();
    const running = recognizer.recognize(new Uint8Array([1]));
    const queued = [2, 3].map((n) => recognizer.recognize(new Uint8Array([n])));
    await vi.waitFor(() => expect(rawRecognizer.recognize).toHaveBeenCalledTimes(1));

    service.shutdownTextRecognitionService();
    release();
    await running;
    await expect(Promise.all(queued)).resolves.toEqual(["unavailable", "unavailable"]);
    expect(rawRecognizer.recognize).toHaveBeenCalledTimes(1);
  });

  it("cancels the pending warm-up, kills live helpers and drops the service", async () => {
    vi.useFakeTimers();
    try {
      const { service } = await load();
      const first = service.getTextRecognitionService();
      const run = vi.fn();
      warmUpDeps.current!.scheduleIdle(run);

      service.shutdownTextRecognitionService();
      expect(killAll).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(60_000);
      expect(run).not.toHaveBeenCalled();
      expect(service.getTextRecognitionService()).toBe(first);
    } finally {
      vi.useRealTimers();
    }
  });

  it("starts no helper for a request that arrives after the quit", async () => {
    const { service } = await load();
    service.shutdownTextRecognitionService();
    const { recognizer } = service.getTextRecognitionService();
    await expect(recognizer.recognize(new Uint8Array([1]))).resolves.toBe("unavailable");
    expect(rawRecognizer.recognize).not.toHaveBeenCalled();
  });

  it("lets the warm-up run when nothing shut the service down", async () => {
    vi.useFakeTimers();
    try {
      const { service } = await load();
      service.getTextRecognitionService();
      const run = vi.fn();
      warmUpDeps.current!.scheduleIdle(run);
      vi.advanceTimersByTime(1);
      expect(run).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
