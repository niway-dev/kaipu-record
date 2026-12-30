import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FLAG_NAMES, flagDefault, releaseFlagsFor } from "@shared/analytics";

const PLATFORM = "win32";
const releaseFlags = releaseFlagsFor(PLATFORM);

it("has release flags to raise on the test platform", () => {
  expect(releaseFlags.length).toBeGreaterThan(0);
});

const posthog = vi.hoisted(() => ({
  init: vi.fn(),
  register: vi.fn(),
  identify: vi.fn(),
  capture: vi.fn(),
  captureException: vi.fn(),
  isFeatureEnabled: vi.fn((_name?: string): boolean | undefined => undefined),
  onFeatureFlags: vi.fn((_callback: () => void) => () => {}),
  opt_out_capturing: vi.fn(),
  opt_in_capturing: vi.fn(),
  has_opted_out_capturing: vi.fn(() => false),
}));
vi.mock("posthog-js", () => ({ default: posthog }));

type Api = {
  adminMode: boolean;
  platform?: string;
  flagOverrides: unknown;
  opsFlags: unknown;
  getSettings: unknown;
  getAdminModeState: unknown;
  setAdminMode: unknown;
  onAdminModeChanged: unknown;
};
const api = window.electronAPI as unknown as Api;
const original = { ...api };

/** A fresh copy of the client (module state), with the window launched in `adminMode`. */
async function launch(options: {
  adminMode: boolean;
  platform?: string;
  overrides?: Record<string, boolean>;
  ops?: Record<string, "on" | "off">;
}) {
  vi.resetModules();
  api.adminMode = options.adminMode;
  api.platform = options.platform ?? PLATFORM;
  api.flagOverrides = options.overrides ?? {};
  api.opsFlags = options.ops ?? {};
  return import("./analytics-client");
}

/** PostHog running and answering `answers`; anything else it has no value for. */
async function withPosthog(
  client: typeof import("./analytics-client"),
  answers: Partial<Record<string, boolean>>,
): Promise<void> {
  vi.stubEnv("VITE_POSTHOG_KEY", "phc_test");
  posthog.isFeatureEnabled.mockImplementation((name?: string) => answers[name ?? ""]);
  client.setAnalyticsEnabled(true, "device-1");
}

describe("flagState with Admin mode", () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => {
    Object.assign(api, original);
    vi.unstubAllEnvs();
  });

  it("turns every release flag on, even before PostHog loads or when it says off", async () => {
    const client = await launch({ adminMode: true });
    for (const name of releaseFlags) {
      expect(client.flagState(name, flagDefault(name, PLATFORM))).toEqual({
        value: true,
        source: "admin",
      });
    }

    await withPosthog(client, Object.fromEntries(releaseFlags.map((name) => [name, false])));
    for (const name of releaseFlags) {
      expect(client.isFlagEnabled(name, flagDefault(name, PLATFORM))).toBe(true);
    }
  });

  it("graduated platform default ignores PostHog false while dev override still wins", async () => {
    const client = await launch({ adminMode: true });
    expect(client.flagState("native-cursor-capture", true)).toEqual({
      value: true,
      source: "default",
    });
    await withPosthog(client, { "native-cursor-capture": false });
    expect(client.flagState("native-cursor-capture", true)).toEqual({
      value: true,
      source: "default",
    });

    const pinned = await launch({
      adminMode: true,
      overrides: { "native-cursor-capture": false },
    });
    await withPosthog(pinned, { "native-cursor-capture": false });
    expect(pinned.flagState("native-cursor-capture", true)).toEqual({
      value: false,
      source: "override",
    });
  });

  it("on macOS a rollout flag is on by default whatever PostHog says (zoom-filmstrip)", async () => {
    const client = await launch({ adminMode: false, platform: "darwin" });
    await withPosthog(client, { "zoom-filmstrip": false });
    expect(client.flagState("zoom-filmstrip", true)).toEqual({ value: true, source: "default" });
  });

  it("on an unreleased platform Admin mode still beats PostHog false", async () => {
    const client = await launch({ adminMode: true, platform: "win32" });
    await withPosthog(client, { "capture-while-recording": false });
    expect(client.flagState("capture-while-recording", false)).toEqual({
      value: true,
      source: "admin",
    });
  });

  it("a dev override still wins over Admin mode", async () => {
    const client = await launch({
      adminMode: true,
      overrides: { "capture-while-recording": false },
    });
    expect(client.flagState("capture-while-recording", false)).toEqual({
      value: false,
      source: "override",
    });
    expect(client.flagState("library-sweep", false)).toEqual({ value: true, source: "admin" });
  });

  it("a release flag pinned to false by an override reads as the override, not Admin", async () => {
    const pinned = releaseFlags[0]!;
    const client = await launch({ adminMode: true, overrides: { [pinned]: false } });
    expect(client.flagState(pinned, false)).toEqual({ value: false, source: "override" });
    for (const name of releaseFlags.slice(1)) {
      expect(client.flagState(name, false)).toEqual({ value: true, source: "admin" });
    }
  });

  it("an override on a flag outside the release set also reads as the override", async () => {
    const client = await launch({ adminMode: true, overrides: { "native-cursor-capture": false } });
    expect(client.flagState("native-cursor-capture", true)).toEqual({
      value: false,
      source: "override",
    });
  });
});

describe("flagState in User mode", () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => {
    Object.assign(api, original);
    vi.unstubAllEnvs();
  });

  it("reads the default while PostHog has not loaded", async () => {
    const client = await launch({ adminMode: false });
    for (const name of FLAG_NAMES) {
      expect(client.flagState(name, flagDefault(name, PLATFORM))).toEqual({
        value: flagDefault(name, PLATFORM),
        source: "default",
      });
    }
  });

  it("reads PostHog first, then the default for a flag PostHog does not know", async () => {
    const client = await launch({ adminMode: false });
    await withPosthog(client, { "capture-while-recording": true });
    expect(client.flagState("capture-while-recording", false)).toEqual({
      value: true,
      source: "posthog",
    });
    expect(client.flagState("synced-workspaces", false)).toEqual({
      value: false,
      source: "default",
    });
  });

  it("a dev override still wins over PostHog", async () => {
    const client = await launch({
      adminMode: false,
      overrides: { "capture-while-recording": false },
    });
    await withPosthog(client, { "capture-while-recording": true });
    expect(client.flagState("capture-while-recording", false)).toEqual({
      value: false,
      source: "override",
    });
  });
});

describe("flagState with the ops panel", () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => {
    Object.assign(api, original);
    vi.unstubAllEnvs();
  });

  const NAME = "synced-workspaces";

  it.each([
    ["on", false, true],
    ["off", true, false],
  ] as const)("%s wins over PostHog, loaded or not", async (decision, posthogSays, value) => {
    const client = await launch({ adminMode: false, ops: { [NAME]: decision } });
    expect(client.flagState(NAME, false)).toEqual({ value, source: "ops" });
    await withPosthog(client, { [NAME]: posthogSays });
    expect(client.flagState(NAME, false)).toEqual({ value, source: "ops" });
  });

  it("leaves a flag it did not decide to PostHog, then the default", async () => {
    const client = await launch({ adminMode: false, ops: { "workspace-directory": "on" } });
    expect(client.flagState(NAME, false)).toEqual({ value: false, source: "default" });
    await withPosthog(client, { [NAME]: true });
    expect(client.flagState(NAME, false)).toEqual({ value: true, source: "posthog" });
  });

  it("loses to a dev pin, a true default and Admin mode", async () => {
    const off = { [NAME]: "off", "capture-while-recording": "off", "image-text": "off" } as const;
    const client = await launch({ adminMode: true, ops: off, overrides: { "image-text": true } });
    expect(client.flagState("image-text", false)).toEqual({ value: true, source: "override" });
    expect(client.flagState("capture-while-recording", true)).toEqual({
      value: true,
      source: "default",
    });
    expect(client.flagState(NAME, false)).toEqual({ value: true, source: "admin" });
  });
});

describe("the mode is the launch value, never the live setting (AC5)", () => {
  type Listener = (state: unknown) => void;
  const listeners: Listener[] = [];

  beforeEach(() => {
    vi.clearAllMocks();
    listeners.length = 0;
  });
  afterEach(() => {
    Object.assign(api, original);
    vi.unstubAllEnvs();
  });

  /** Main changes the setting mid-session the ways it can: the push, the call, the reads. */
  async function changeSettingMidSession(live: {
    isAdmin: boolean;
    adminModeSetting: boolean;
    effective: boolean;
  }) {
    const state = { ...live, restartPending: true };
    const reads = {
      getSettings: vi.fn(async () => ({ adminMode: live.adminModeSetting })),
      getAdminModeState: vi.fn(async () => state),
      setAdminMode: vi.fn(async () => state),
    };
    // The launch argument (`api.adminMode`) stays: it comes from argv and is fixed per process.
    // Every live source is a spy, and the client must call none of them.
    Object.assign(api, reads);
    for (const listener of listeners) listener(state);
    return reads;
  }

  async function launchListening(adminMode: boolean) {
    api.onAdminModeChanged = (listener: Listener) => {
      listeners.push(listener);
      return () => {};
    };
    return launch({ adminMode });
  }

  const readAll = (client: typeof import("./analytics-client")) =>
    FLAG_NAMES.map((name) => client.flagState(name, flagDefault(name, PLATFORM)));

  it("turning the preference off mid-session changes no flag until relaunch", async () => {
    const client = await launchListening(true);
    await withPosthog(client, Object.fromEntries(releaseFlags.map((name) => [name, false])));
    const before = readAll(client);
    expect(releaseFlags.every((name) => client.flagState(name, false).source === "admin")).toBe(
      true,
    );

    const reads = await changeSettingMidSession({
      isAdmin: false,
      adminModeSetting: false,
      effective: true,
    });

    expect(readAll(client)).toEqual(before);
    for (const read of Object.values(reads)) expect(read).not.toHaveBeenCalled();
    // The client never subscribes to the live state: the launch value is all it reads.
    expect(listeners).toHaveLength(0);
  });

  it("turning the preference on mid-session changes no flag until relaunch", async () => {
    const client = await launchListening(false);
    const before = readAll(client);
    expect(releaseFlags.every((name) => client.flagState(name, false).value === false)).toBe(true);

    const reads = await changeSettingMidSession({
      isAdmin: true,
      adminModeSetting: true,
      effective: false,
    });

    expect(readAll(client)).toEqual(before);
    for (const read of Object.values(reads)) expect(read).not.toHaveBeenCalled();
    expect(listeners).toHaveLength(0);
  });
});
