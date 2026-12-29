import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { access, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { IPC_CHANNELS } from "@shared/types/ipc";

const state = vi.hoisted(() => ({
  dir: "",
  active: { id: "ws-a", path: "" },
  folders: [] as Array<{ id: string; path: string }>,
  generation: 1,
  handle: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
  committed: [] as Array<() => void>,
  sent: [] as string[],
  gateRuns: 0,
  activeRuns: 0,
  gateClosed: false,
  accountChanged: null as ((userId: string | null) => void) | null,
}));

vi.mock("electron", () => ({
  app: { getPath: () => state.dir, on: () => {} },
  ipcMain: {
    handle: (channel: string, fn: (event: unknown, ...args: unknown[]) => unknown) =>
      state.handle.set(channel, fn),
    on: () => {},
  },
  BrowserWindow: {
    getAllWindows: () => [
      {
        isDestroyed: () => false,
        webContents: { send: (channel: string) => state.sent.push(channel) },
      },
    ],
    fromWebContents: () => null,
  },
  dialog: { showOpenDialog: vi.fn(), showMessageBox: vi.fn() },
  nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
  shell: { openPath: vi.fn(async () => ""), showItemInFolder: vi.fn() },
}));
vi.mock("../infrastructure/settings-store", () => ({ getAppSettings: () => ({ locale: "en" }) }));
vi.mock("../app-shutdown", () => ({
  appShutdown: { isQuitting: () => false, register: () => () => {} },
}));
vi.mock("../workspaces", () => ({
  workspaceFolders: () => state.folders,
  activeWorkspace: () => state.active,
  onActiveWorkspaceCommitted: (listener: () => void) => {
    state.committed.push(listener);
  },
  activeEvictionProbe: () => null,
  activeStagingDir: () => null,
  activeScratch: () => null,
  ownsLegacyCloud: () => true,
  workspaceGate: () => ({
    get switching() {
      return false;
    },
    get stamp() {
      return { workspaceId: state.active.id, generation: state.generation };
    },
    run: (_stamp: unknown, fn: () => unknown) => {
      if (state.gateClosed) return Promise.reject(new Error("stale workspace"));
      state.gateRuns += 1;
      return Promise.resolve().then(fn);
    },
    runActive: (id: string, fn: () => unknown) => {
      if (state.gateClosed) return Promise.reject(new Error("stale workspace"));
      state.activeRuns += 1;
      return id === state.active.id
        ? Promise.resolve().then(fn)
        : Promise.reject(new Error("stale workspace"));
    },
  }),
}));
vi.mock("./vault-location", () => ({
  vaultDirectory: () => ({ path: state.active.path, isCustom: false }),
  setVaultDirectory: vi.fn(),
  resetVaultDirectory: vi.fn(),
}));
vi.mock("./tag-repository", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./tag-repository")>()),
  loadDeviceId: async () => "test-device",
}));

import { LibraryVault } from "./library-vault";
import { SimulatedCrash, VaultTrash } from "./vault-trash";
import {
  initializeVaultTrash,
  registerLibraryVaultHandlers,
  sweepAgedTrash,
  trashThumbnailFilePath,
} from "./index";
import { vaultActivity } from "./vault-activity";

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function seedItem(dir: string, id: string, assetId: string): Promise<void> {
  await mkdir(join(dir, ".kaipu"), { recursive: true });
  await writeFile(join(dir, `${id}.mp4`), `media ${id}`);
  await writeFile(
    join(dir, ".kaipu", `${id}.json`),
    JSON.stringify({ sidecarVersion: 2, assetId, title: id }),
  );
}

describe("VaultTrash — workspace changes and startup purge", () => {
  let root: string;
  let dirA: string;
  let dirB: string;
  let entryA: string;
  let movingB: string;
  let immediateB: string;

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "kaipu-trash-workspace-"));
    dirA = join(root, "a");
    dirB = join(root, "b");
    state.dir = root;
    state.active = { id: "ws-a", path: dirA };
    await mkdir(dirA, { recursive: true });
    await mkdir(dirB, { recursive: true });

    await seedItem(dirA, "Start", "asset-start");
    const crashA = new VaultTrash(new LibraryVault(dirA, "ws-a"), {
      deviceId: "test-device",
      workspaceId: "ws-a",
      hooks: {
        after(step) {
          if (step === "media-moved") throw new SimulatedCrash(step);
        },
      },
    });
    await expect(
      crashA.trashItems([{ id: "Start", assetId: "asset-start" }]),
    ).rejects.toBeInstanceOf(SimulatedCrash);
    entryA = (await readdir(join(dirA, ".kaipu", "trash")))[0]!;

    await seedItem(dirB, "Move", "asset-move");
    const crashB = new VaultTrash(new LibraryVault(dirB, "ws-b"), {
      deviceId: "test-device",
      workspaceId: "ws-b",
      hooks: {
        after(step) {
          if (step === "media-moved") throw new SimulatedCrash(step);
        },
      },
    });
    await expect(crashB.trashItems([{ id: "Move", assetId: "asset-move" }])).rejects.toBeInstanceOf(
      SimulatedCrash,
    );
    movingB = (await readdir(join(dirB, ".kaipu", "trash")))[0]!;

    await seedItem(dirB, "Gone", "asset-gone");
    const crashImmediate = new VaultTrash(new LibraryVault(dirB, "ws-b"), {
      deviceId: "test-device",
      workspaceId: "ws-b",
      hooks: {
        after(step) {
          if (step === "manifest-trashed") throw new SimulatedCrash(step);
        },
      },
    });
    await expect(
      crashImmediate.trashItems([{ id: "Gone", assetId: "asset-gone" }], "immediate-delete"),
    ).rejects.toBeInstanceOf(SimulatedCrash);
    immediateB = (await readdir(join(dirB, ".kaipu", "trash"))).find((name) => name !== movingB)!;

    registerLibraryVaultHandlers({
      auth: {
        getCurrentAccount: () => null,
        onAccountChanged: (listener: (userId: string | null) => void) => {
          state.accountChanged = listener;
          return () => {};
        },
      } as never,
      serverUrl: "http://localhost",
      isExportActive: () => false,
    });
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await rm(root, { recursive: true, force: true });
  });

  it("recovers the active workspace without waiting for the 30-day purge, then recovers and cleans on switch", async () => {
    const purge = vi
      .spyOn(VaultTrash.prototype, "purgeExpired")
      .mockImplementation(() => new Promise(() => {}));
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const outcome = await Promise.race([
      initializeVaultTrash().then(() => "returned"),
      new Promise<string>((resolve) => {
        timeout = setTimeout(() => resolve("timeout"), 300);
      }),
    ]);
    if (timeout) clearTimeout(timeout);
    expect(outcome).toBe("returned");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(purge).toHaveBeenCalled();
    const manifestA = JSON.parse(
      await readFile(join(dirA, ".kaipu", "trash", entryA, "manifest.json"), "utf-8"),
    ) as { state: string };
    expect(manifestA.state).toBe("trashed");

    state.active = { id: "ws-b", path: dirB };
    state.generation += 1;
    for (const listener of state.committed) listener();

    const list = state.handle.get(IPC_CHANNELS.trashList)!;
    const listed = (await list(
      {},
      { workspaceId: "ws-b", generation: state.generation },
    )) as Array<{
      entryId: string;
    }>;
    expect(listed.map((entry) => entry.entryId)).toEqual([movingB]);
    expect(await exists(join(dirB, ".kaipu", "trash", immediateB))).toBe(false);
    const manifestB = JSON.parse(
      await readFile(join(dirB, ".kaipu", "trash", movingB, "manifest.json"), "utf-8"),
    ) as { state: string };
    expect(manifestB.state).toBe("trashed");
    expect(state.sent).toContain(IPC_CHANNELS.libraryChanged);
    purge.mockRestore();
  });

  it("does not start a recovery sweep from each trash thumbnail request while recovery fails", async () => {
    state.active = { id: "ws-b", path: dirB };
    state.generation += 1;
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
    const recover = vi
      .spyOn(VaultTrash.prototype, "recover")
      .mockRejectedValue(new Error("maintenance mode"));
    try {
      for (const listener of state.committed) listener();
      for (let i = 0; i < 50 && recover.mock.calls.length === 0; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      expect(recover).toHaveBeenCalledTimes(1);

      const unknown = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
      for (let i = 0; i < 3; i += 1) {
        expect(await trashThumbnailFilePath(unknown)).toBeNull();
      }
      expect(recover).toHaveBeenCalledTimes(1);
    } finally {
      recover.mockRestore();
      errorLog.mockRestore();
    }
  });

  it("retries recovery after a swallowed sweep failure instead of caching it", async () => {
    state.active = { id: "ws-b", path: dirB };
    await seedItem(dirB, "Retry", "asset-retry");
    const crash = new VaultTrash(new LibraryVault(dirB, "ws-b"), {
      deviceId: "test-device",
      workspaceId: "ws-b",
      hooks: {
        after(step) {
          if (step === "media-moved") throw new SimulatedCrash(step);
        },
      },
    });
    await expect(
      crash.trashItems([{ id: "Retry", assetId: "asset-retry" }]),
    ).rejects.toBeInstanceOf(SimulatedCrash);
    const retryEntry = (await readdir(join(dirB, ".kaipu", "trash"))).find(
      (name) => name !== movingB,
    )!;

    state.generation += 1;
    const recover = vi
      .spyOn(VaultTrash.prototype, "recover")
      .mockRejectedValueOnce(new Error("maintenance mode"));
    try {
      for (const listener of state.committed) listener();
      const list = state.handle.get(IPC_CHANNELS.trashList)!;
      const stamp = { workspaceId: "ws-b", generation: state.generation };
      await list({}, stamp);
      const afterFailure = JSON.parse(
        await readFile(join(dirB, ".kaipu", "trash", retryEntry, "manifest.json"), "utf-8"),
      ) as { state: string };
      expect(afterFailure.state).toBe("moving");

      await list({}, stamp);
      const afterRetry = JSON.parse(
        await readFile(join(dirB, ".kaipu", "trash", retryEntry, "manifest.json"), "utf-8"),
      ) as { state: string };
      expect(afterRetry.state).toBe("trashed");
      expect(recover).toHaveBeenCalledTimes(2);
    } finally {
      recover.mockRestore();
    }
  });

  it("keeps retrying recovery when a sweep reports failed entries", async () => {
    state.active = { id: "ws-b", path: dirB };
    state.generation += 1;
    const recover = vi
      .spyOn(VaultTrash.prototype, "recover")
      .mockResolvedValueOnce({ touched: [], failed: ["entry-x"] })
      .mockResolvedValueOnce({ touched: [], failed: [] });
    const purge = vi.spyOn(VaultTrash.prototype, "purgeImmediateDeletes").mockResolvedValue([]);
    try {
      const list = state.handle.get(IPC_CHANNELS.trashList)!;
      const stamp = { workspaceId: "ws-b", generation: state.generation };
      await list({}, stamp);
      await list({}, stamp);
      expect(recover).toHaveBeenCalledTimes(2);
    } finally {
      recover.mockRestore();
      purge.mockRestore();
    }
  });

  it("purges expired entries in inactive registered workspaces under the gate and vault activity", async () => {
    state.active = { id: "ws-a", path: dirA };
    state.generation += 1;
    state.folders = [
      { id: "ws-a", path: dirA },
      { id: "ws-b", path: dirB },
    ];
    await seedItem(dirB, "Expired", "asset-expired");
    const inactiveTrash = new VaultTrash(new LibraryVault(dirB, "ws-b"), {
      deviceId: "test-device",
      workspaceId: "ws-b",
      now: () => 1_000,
    });
    const entryId = (
      await inactiveTrash.trashItems([{ id: "Expired", assetId: "asset-expired" }])
    )[0]!.entryId!;
    const runSpy = vi.spyOn(vaultActivity, "run");
    state.gateRuns = 0;
    try {
      await sweepAgedTrash();
      expect(await exists(join(dirB, ".kaipu", "trash", entryId))).toBe(false);
      expect(state.gateRuns).toBeGreaterThanOrEqual(2);
      expect(runSpy.mock.calls.length).toBeGreaterThanOrEqual(3);
    } finally {
      runSpy.mockRestore();
    }
  });

  it("retries inactive workspace cloud deletes under the gate and vault activity", async () => {
    state.active = { id: "ws-a", path: dirA };
    state.generation += 1;
    state.folders = [
      { id: "ws-a", path: dirA },
      { id: "ws-b", path: dirB },
    ];
    await mkdir(join(dirA, ".kaipu", "trash"), { recursive: true });
    await mkdir(join(dirB, ".kaipu", "trash"), { recursive: true });
    const retry = vi
      .spyOn(VaultTrash.prototype, "retryPendingCloudDeletes")
      .mockResolvedValue({ removed: [], pending: 1, retryable: 0 });
    const runSpy = vi.spyOn(vaultActivity, "run");
    state.gateRuns = 0;
    try {
      state.accountChanged?.("u1");
      for (let i = 0; i < 100 && retry.mock.calls.length < 2; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      expect(retry.mock.calls.length).toBeGreaterThanOrEqual(2);
      expect(state.gateRuns).toBeGreaterThanOrEqual(1);
      expect(runSpy.mock.calls.length).toBeGreaterThanOrEqual(2);
    } finally {
      retry.mockRestore();
      runSpy.mockRestore();
    }
  });

  it("broadcasts a library change when recovery changed entries before purge throws", async () => {
    state.active = { id: "ws-b", path: dirB };
    state.generation += 1;
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
    const recover = vi
      .spyOn(VaultTrash.prototype, "recover")
      .mockResolvedValueOnce({ touched: ["entry-x"], failed: [] });
    const purge = vi
      .spyOn(VaultTrash.prototype, "purgeImmediateDeletes")
      .mockRejectedValueOnce(new Error("readdir failed"));
    try {
      state.sent.length = 0;
      const list = state.handle.get(IPC_CHANNELS.trashList)!;
      await list({}, { workspaceId: "ws-b", generation: state.generation });
      expect(state.sent).toContain(IPC_CHANNELS.libraryChanged);
    } finally {
      recover.mockRestore();
      purge.mockRestore();
      errorLog.mockRestore();
    }
  });

  it("a failed sweep leaves a live cloud retry timer alone", async () => {
    state.active = { id: "ws-a", path: dirA };
    state.generation += 1;
    state.folders = [{ id: "ws-a", path: dirA }];
    const entryId = "55555555-5555-4555-8555-555555555555";
    const entryDir = join(dirA, ".kaipu", "trash", entryId);
    await mkdir(entryDir, { recursive: true });
    await writeFile(
      join(entryDir, "manifest.json"),
      JSON.stringify({
        version: 1,
        state: "trashed",
        kind: "trash",
        deviceId: "test-device",
        assetId: "asset-pending",
        originalId: "Pending",
        originalPaths: ["Pending.mp4"],
        trashedAt: 1,
        bytes: 1,
        title: "Pending",
        mediaKind: "recording",
        cloud: { userId: "u1", deletePending: true },
      }),
    );
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
    const purge = vi.spyOn(VaultTrash.prototype, "purgeExpired").mockResolvedValue([]);
    try {
      await sweepAgedTrash();
      expect(vi.getTimerCount()).toBeGreaterThan(0);
      state.gateClosed = true;
      await sweepAgedTrash();
      expect(vi.getTimerCount()).toBeGreaterThan(0);
    } finally {
      state.gateClosed = false;
      purge.mockRestore();
      errorLog.mockRestore();
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });
});
