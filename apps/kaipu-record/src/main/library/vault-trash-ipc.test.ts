import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { IPC_CHANNELS } from "@shared/types/ipc";

const state = vi.hoisted(() => ({
  dir: "",
  handle: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
  sent: [] as Array<{ channel: string; args: unknown[] }>,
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
        webContents: {
          send: (channel: string, ...args: unknown[]) => state.sent.push({ channel, args }),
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
  activeWorkspace: () => ({ id: "ws-test", path: join(state.dir, "vault") }),
  onActiveWorkspaceCommitted: () => {},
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

const STAMP = { workspaceId: "ws-test", generation: 1 };
const EVENT = {};

function handler(channel: string): (...args: unknown[]) => Promise<unknown> {
  const fn = state.handle.get(channel);
  if (!fn) throw new Error(`no handler registered for ${channel}`);
  return async (...args) => fn(EVENT, STAMP, ...args);
}

describe("library IPC — Trash handlers and entry-id validation", () => {
  let vault: string;
  let assetId = "";

  beforeAll(async () => {
    state.dir = await mkdtemp(join(tmpdir(), "kaipu-ipc-trash-"));
    vault = join(state.dir, "vault");
    await mkdir(join(vault, ".kaipu"), { recursive: true });
    await writeFile(join(vault, "Demo.mp4"), "video bytes");
    await writeFile(
      join(vault, ".kaipu", "Demo.json"),
      JSON.stringify({ sidecarVersion: 2, assetId: "asset-demo", title: "Demo take" }),
    );
    await writeFile(join(vault, ".kaipu", "Demo.jpg"), "thumb");
    assetId = "asset-demo";
    registerLibraryVaultHandlers({
      auth: { getCurrentAccount: () => null, onAccountChanged: () => () => {} } as never,
      serverUrl: "http://localhost",
      isExportActive: () => false,
    });
  });
  afterAll(async () => {
    await rm(state.dir, { recursive: true, force: true });
  });
  beforeEach(() => {
    state.sent.length = 0;
  });

  it("registers list, trash, restore, delete and empty", () => {
    for (const channel of [
      IPC_CHANNELS.trashList,
      IPC_CHANNELS.trashItems,
      IPC_CHANNELS.trashRestore,
      IPC_CHANNELS.trashDelete,
      IPC_CHANNELS.trashEmpty,
    ]) {
      expect(state.handle.has(channel), channel).toBe(true);
    }
  });

  it("round-trips through the handlers and broadcasts library changes", async () => {
    expect(await handler(IPC_CHANNELS.trashList)()).toEqual([]);

    const outcomes = (await handler(IPC_CHANNELS.trashItems)([{ id: "Demo", assetId }])) as Array<{
      ok: boolean;
      entryId?: string;
    }>;
    expect(outcomes).toEqual([{ id: "Demo", assetId, ok: true, entryId: expect.any(String) }]);
    const entryId = outcomes[0]!.entryId!;
    expect(state.sent.some((event) => event.channel === IPC_CHANNELS.libraryChanged)).toBe(true);
    expect(
      await readFile(join(vault, ".kaipu", "trash", entryId, "manifest.json"), "utf-8"),
    ).toContain('"state": "trashed"');

    const listed = (await handler(IPC_CHANNELS.trashList)()) as Array<{ entryId: string }>;
    expect(listed.map((entry) => entry.entryId)).toEqual([entryId]);

    state.sent.length = 0;
    const restored = (await handler(IPC_CHANNELS.trashRestore)([entryId])) as Array<{
      ok: boolean;
      id?: string;
    }>;
    expect(restored).toEqual([{ entryId, ok: true, id: "Demo", assetId, renamed: false }]);
    expect(state.sent.some((event) => event.channel === IPC_CHANNELS.libraryChanged)).toBe(true);
    expect(await readFile(join(vault, "Demo.mp4"), "utf-8")).toBe("video bytes");

    const again = (await handler(IPC_CHANNELS.trashItems)([{ id: "Demo", assetId }])) as Array<{
      entryId: string;
    }>;
    const secondEntry = again[0]!.entryId;
    expect(await handler(IPC_CHANNELS.trashDelete)(secondEntry)).toEqual({ ok: true });
    expect(await handler(IPC_CHANNELS.trashList)()).toEqual([]);
    expect(await handler(IPC_CHANNELS.trashEmpty)()).toEqual({ deleted: 0, skipped: 0 });
  });

  it("refuses a non-UUID entry id and malformed payloads", async () => {
    await expect(handler(IPC_CHANNELS.trashRestore)(["not-a-uuid"])).rejects.toThrow(
      "trash: invalid entry id",
    );
    await expect(handler(IPC_CHANNELS.trashRestore)("nope")).rejects.toThrow(
      "trash: entry ids must be an array",
    );
    await expect(handler(IPC_CHANNELS.trashDelete)("not-a-uuid")).rejects.toThrow(
      "trash: invalid entry id",
    );
    await expect(handler(IPC_CHANNELS.trashItems)([{ id: "Demo" }])).rejects.toThrow(
      "trash: invalid item",
    );
    await expect(handler(IPC_CHANNELS.trashItems)([], "bogus")).rejects.toThrow(
      "trash: invalid kind",
    );
    expect(state.sent).toEqual([]);
  });
});
