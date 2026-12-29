import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { IPC_CHANNELS } from "@shared/types/ipc";

const state = vi.hoisted(() => ({
  dir: "",
  handle: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
  on: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
  sent: [] as Array<{ channel: string; args: unknown[] }>,
  accountChanged: null as ((userId: string | null) => void) | null,
  committed: [] as Array<() => void>,
}));

vi.mock("electron", () => ({
  app: { getPath: () => state.dir, on: () => {} },
  ipcMain: {
    handle: (channel: string, fn: (event: unknown, ...args: unknown[]) => unknown) => {
      state.handle.set(channel, fn);
    },
    on: (channel: string, fn: (event: unknown, ...args: unknown[]) => unknown) => {
      state.on.set(channel, fn);
    },
  },
  BrowserWindow: {
    getAllWindows: () => [
      {
        isDestroyed: () => false,
        webContents: {
          send: (channel: string, ...args: unknown[]) => state.sent.push({ channel, args }),
          on: () => {},
        },
      },
    ],
    fromWebContents: () => null,
  },
  dialog: { showOpenDialog: vi.fn(), showMessageBox: vi.fn() },
  nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
  shell: { openPath: vi.fn(async () => ""), showItemInFolder: vi.fn() },
}));
vi.mock("../infrastructure/settings-store", () => ({ getAppSettings: () => ({ locale: "en" }) }));
vi.mock("../workspaces", () => ({
  workspaceFolders: () => [],
  activeWorkspace: () => ({ id: "ws-test", path: join(state.dir, "vault") }),
  onActiveWorkspaceCommitted: (listener: () => void) => state.committed.push(listener),
  activeEvictionProbe: () => null,
  activeStagingDir: () => null,
  activeScratch: () => null,
  ownsLegacyCloud: () => true,
  workspaceGate: () => ({
    run: (_stamp: unknown, fn: () => unknown) => Promise.resolve().then(fn),
  }),
}));
vi.mock("./vault-location", () => ({
  vaultDirectory: () => ({ path: join(state.dir, "vault"), isCustom: false }),
  setVaultDirectory: vi.fn(),
  resetVaultDirectory: vi.fn(),
}));
vi.mock("./tag-repository", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./tag-repository")>()),
  loadDeviceId: async () => "test-device",
}));

import { registerLibraryVaultHandlers } from "./index";
import { resetLibrarySweepFlagForTest } from "./sweep-flag";

const STAMP = { workspaceId: "ws-test", generation: 1 };

function handler(channel: string, sender = fakeSender()): (...args: unknown[]) => Promise<unknown> {
  const fn = state.handle.get(channel);
  if (!fn) throw new Error(`no handler registered for ${channel}`);
  return async (...args) => fn({ sender }, STAMP, ...args);
}

function fakeSender(id = 1) {
  const listeners = new Map<string, Array<(...args: unknown[]) => void>>();
  return {
    id,
    isDestroyed: () => false,
    once: (event: string, fn: (...args: unknown[]) => void) => {
      const list = listeners.get(event) ?? [];
      list.push(fn);
      listeners.set(event, list);
    },
    on: (event: string, fn: (...args: unknown[]) => void) => {
      const list = listeners.get(event) ?? [];
      list.push(fn);
      listeners.set(event, list);
    },
    emit: (event: string, ...args: unknown[]) => {
      for (const fn of listeners.get(event) ?? []) fn(...args);
    },
  };
}

async function waitUntil(condition: () => boolean | Promise<boolean>, timeoutMs = 2_000) {
  const start = Date.now();
  for (;;) {
    if (await condition()) return;
    if (Date.now() - start > timeoutMs) throw new Error("waitUntil timed out");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

describe("Sweep IPC", () => {
  let vault: string;

  beforeAll(async () => {
    state.dir = await mkdtemp(join(tmpdir(), "kaipu-ipc-sweep-"));
    vault = join(state.dir, "vault");
    await mkdir(join(vault, ".kaipu"), { recursive: true });
    await writeFile(join(vault, "Demo.mp4"), "video bytes");
    await writeFile(
      join(vault, ".kaipu", "Demo.json"),
      JSON.stringify({ sidecarVersion: 2, assetId: "asset-demo", title: "Demo take" }),
    );
    registerLibraryVaultHandlers({
      auth: {
        getCurrentAccount: () => null,
        onAccountChanged: (callback: (userId: string | null) => void) => {
          state.accountChanged = callback;
          return () => {};
        },
      } as never,
      serverUrl: "http://localhost",
      isExportActive: () => false,
    });
  });
  afterAll(async () => {
    resetLibrarySweepFlagForTest();
    await rm(state.dir, { recursive: true, force: true });
  });
  beforeEach(() => {
    state.sent.length = 0;
  });

  it("refuses sweep apply while library-sweep is off and allows it when reported on", async () => {
    resetLibrarySweepFlagForTest();
    await expect(
      handler(IPC_CHANNELS.sweepApply)([{ assetId: "asset-demo", action: "keep" }]),
    ).rejects.toThrow("sweep: disabled");
    state.on.get(IPC_CHANNELS.librarySweepFlag)?.({}, true);
    expect(await handler(IPC_CHANNELS.sweepBegin)()).toEqual({ ok: true, finalized: 0 });
    const result = (await handler(IPC_CHANNELS.sweepApply)([
      { assetId: "asset-demo", action: "favoriteOnly" },
    ])) as { applied: unknown[]; failed: unknown[] };
    expect(result.failed).toEqual([]);
    expect(result.applied).toEqual([{ assetId: "asset-demo", action: "favoriteOnly" }]);
  });

  it("toggles favourite through library:set-favorite and restores it through sweep undo", async () => {
    state.on.get(IPC_CHANNELS.librarySweepFlag)?.({}, true);
    const setFavorite = handler(IPC_CHANNELS.setFavorite);
    await setFavorite("Demo", "asset-demo", true);
    expect(state.sent.some((event) => event.channel === IPC_CHANNELS.libraryChanged)).toBe(true);
    let sidecar = JSON.parse(await readFile(join(vault, ".kaipu", "Demo.json"), "utf-8"));
    expect(sidecar.favorite).toBe(true);

    await setFavorite("Demo", "asset-demo", false);
    sidecar = JSON.parse(await readFile(join(vault, ".kaipu", "Demo.json"), "utf-8"));
    expect(sidecar.favorite).toBe(false);

    const result = (await handler(IPC_CHANNELS.sweepApply)([
      { assetId: "asset-demo", action: "trash" },
    ])) as { batchId: string };
    const undone = (await handler(IPC_CHANNELS.sweepUndo)(result.batchId)) as { ok: boolean };
    expect(undone.ok).toBe(true);
    sidecar = JSON.parse(await readFile(join(vault, ".kaipu", "Demo.json"), "utf-8"));
    expect(sidecar.favorite).toBe(false);
  });

  it("finalizes deferred Delete-now entries on window close/reload, workspace switch, account switch or a new sweep", async () => {
    state.on.get(IPC_CHANNELS.librarySweepFlag)?.({}, true);
    const applyDeleteNow = async (sender = fakeSender()) => {
      const result = (await handler(
        IPC_CHANNELS.sweepApply,
        sender,
      )([{ assetId: "asset-demo", action: "deleteNow" }])) as {
        batchId: string;
        applied: Array<{ entryId: string }>;
      };
      return result.applied[0]!.entryId;
    };
    const restore = handler(IPC_CHANNELS.trashRestore) as unknown as (
      ids: string[],
    ) => Promise<Array<{ ok: boolean }>>;

    // Window destroyed (close/reload cleanup listener).
    const sender = fakeSender(11);
    const entry1 = await applyDeleteNow(sender);
    sender.emit("destroyed");
    await waitUntil(async () => !(await restore([entry1]))[0]!.ok);

    // Renderer reload navigation.
    const sender2 = fakeSender(12);
    const entry2 = await applyDeleteNow(sender2);
    sender2.emit("did-start-navigation", {}, "file:///index.html", false, true);
    await waitUntil(async () => !(await restore([entry2]))[0]!.ok);

    // Workspace switch.
    const entry3 = await applyDeleteNow();
    for (const listener of state.committed) listener();
    await waitUntil(async () => !(await restore([entry3]))[0]!.ok);

    // Account switch.
    const entry4 = await applyDeleteNow();
    state.accountChanged?.("someone");
    await waitUntil(async () => !(await restore([entry4]))[0]!.ok);

    // New sweep opened in the same window.
    const sender5 = fakeSender(13);
    const entry5 = await applyDeleteNow(sender5);
    await handler(IPC_CHANNELS.sweepBegin, sender5)();
    expect((await restore([entry5]))[0]!.ok).toBe(false);
  });
});
