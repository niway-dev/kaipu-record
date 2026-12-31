import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { IPC_CHANNELS } from "@shared/types/ipc";

const state = vi.hoisted(() => ({
  dir: "",
  handle: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
  sent: [] as Array<{ channel: string; args: unknown[] }>,
  deviceIdLoads: 0,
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
  workspaceFolders: () => [],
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
  loadDeviceId: async () => {
    state.deviceIdLoads += 1;
    return "test-device";
  },
}));

import { registerLibraryVaultHandlers } from "./index";
import { VaultTrash } from "./vault-trash";

async function exists(path: string): Promise<boolean> {
  try {
    await readFile(path);
    return true;
  } catch {
    return false;
  }
}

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

  it("shares one cached device-id load between Trash and tags", async () => {
    await handler(IPC_CHANNELS.trashList)();
    expect(state.deviceIdLoads).toBe(1);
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

  it("broadcasts when one item fails in a batch and another moves", async () => {
    const outside = join(state.dir, "outside-bad.jpg");
    await writeFile(outside, "outside bytes");
    await writeFile(join(vault, "Bad.mp4"), "bad media");
    await writeFile(
      join(vault, ".kaipu", "Bad.json"),
      JSON.stringify({ sidecarVersion: 2, assetId: "asset-bad", title: "Bad" }),
    );
    await symlink(outside, join(vault, ".kaipu", "Bad.jpg"));
    await writeFile(join(vault, "GoodBatch.mp4"), "good media");
    await writeFile(
      join(vault, ".kaipu", "GoodBatch.json"),
      JSON.stringify({ sidecarVersion: 2, assetId: "asset-good-batch", title: "GoodBatch" }),
    );
    state.sent.length = 0;

    const outcomes = (await handler(IPC_CHANNELS.trashItems)([
      { id: "Bad", assetId: "asset-bad" },
      { id: "GoodBatch", assetId: "asset-good-batch" },
    ])) as Array<{ id: string; ok: boolean; reason?: string; entryId?: string }>;
    expect(outcomes[0]).toMatchObject({ id: "Bad", ok: false, reason: "failed" });
    expect(outcomes[1]).toMatchObject({ id: "GoodBatch", ok: true });
    expect(state.sent.some((event) => event.channel === IPC_CHANNELS.libraryChanged)).toBe(true);
    expect(await readFile(outside, "utf-8")).toBe("outside bytes");
    const entryId = outcomes[1]!.entryId!;
    await handler(IPC_CHANNELS.trashRestore)([entryId]);
  });

  it("lets a window rename the screenshot it holds, while another window sees it open", async () => {
    await writeFile(join(vault, "ShotRename.png"), "png bytes");
    await writeFile(
      join(vault, ".kaipu", "ShotRename.json"),
      JSON.stringify({
        sidecarVersion: 2,
        assetId: "asset-shot-rename",
        title: "ShotRename",
      }),
    );
    const fakeSender = (id: number) => ({
      id,
      isDestroyed: () => false,
      once: () => {},
      on: () => {},
    });
    const sender1 = fakeSender(7);
    const sender2 = fakeSender(8);
    const acquire = state.handle.get(IPC_CHANNELS.editorSessionAcquire)!;
    const rename = state.handle.get(IPC_CHANNELS.renameLocalRecording)!;

    expect(await acquire({ sender: sender1 }, STAMP, "asset-shot-rename", "screenshot")).toBe(
      "ShotRename",
    );

    const own = await rename(
      { sender: sender1 },
      STAMP,
      "ShotRename",
      "asset-shot-rename",
      "My Shot",
    );
    expect(own).toMatchObject({
      file: "renamed",
      recording: { id: "My Shot", assetId: "asset-shot-rename" },
    });

    const other = await rename(
      { sender: sender2 },
      STAMP,
      "My Shot",
      "asset-shot-rename",
      "Other Title",
    );
    expect(other).toMatchObject({ file: "kept-old-name", reason: "editing" });
    expect(await readFile(join(vault, "My Shot.png"), "utf-8")).toBe("png bytes");
  });

  it("broadcasts a library change when delete or empty throws part-way", async () => {
    const del = vi
      .spyOn(VaultTrash.prototype, "deleteEntry")
      .mockRejectedValueOnce(new Error("EIO"));
    const empty = vi.spyOn(VaultTrash.prototype, "empty").mockRejectedValueOnce(new Error("EIO"));
    try {
      state.sent.length = 0;
      await expect(
        handler(IPC_CHANNELS.trashDelete)("dddddddd-dddd-4ddd-8ddd-dddddddddddd"),
      ).rejects.toThrow("EIO");
      expect(state.sent.some((event) => event.channel === IPC_CHANNELS.libraryChanged)).toBe(true);
      state.sent.length = 0;
      await expect(handler(IPC_CHANNELS.trashEmpty)()).rejects.toThrow("EIO");
      expect(state.sent.some((event) => event.channel === IPC_CHANNELS.libraryChanged)).toBe(true);
    } finally {
      del.mockRestore();
      empty.mockRestore();
    }
  });

  it("still blocks a same-window rename while that window holds the item in the video editor", async () => {
    await writeFile(join(vault, "ClipRename.mp4"), "video bytes");
    await writeFile(
      join(vault, ".kaipu", "ClipRename.json"),
      JSON.stringify({
        sidecarVersion: 2,
        assetId: "asset-clip-rename",
        title: "ClipRename",
      }),
    );
    const sender = {
      id: 11,
      isDestroyed: () => false,
      once: () => {},
      on: () => {},
    };
    const acquire = state.handle.get(IPC_CHANNELS.editorSessionAcquire)!;
    const rename = state.handle.get(IPC_CHANNELS.renameLocalRecording)!;

    expect(await acquire({ sender }, STAMP, "asset-clip-rename")).toBe("ClipRename");
    const result = await rename({ sender }, STAMP, "ClipRename", "asset-clip-rename", "My Clip");
    expect(result).toMatchObject({ file: "kept-old-name", reason: "editing" });
    expect(await readFile(join(vault, "ClipRename.mp4"), "utf-8")).toBe("video bytes");
    expect(await exists(join(vault, "My Clip.mp4"))).toBe(false);
    const sidecar = JSON.parse(
      await readFile(join(vault, ".kaipu", "ClipRename.json"), "utf-8"),
    ) as { title: string };
    expect(sidecar.title).toBe("My Clip");
  });

  it("broadcasts a saved title when the stem stays unchanged", async () => {
    await writeFile(join(vault, "StemSame.mp4"), "video bytes");
    await writeFile(
      join(vault, ".kaipu", "StemSame.json"),
      JSON.stringify({
        sidecarVersion: 2,
        assetId: "asset-stem-same",
        title: "StemSame",
      }),
    );
    const rename = state.handle.get(IPC_CHANNELS.renameLocalRecording)!;
    state.sent.length = 0;
    const result = await rename(
      { sender: { id: 13 } },
      STAMP,
      "StemSame",
      "asset-stem-same",
      "StemSame?",
    );
    expect(result).toMatchObject({
      file: "unchanged",
      recording: { id: "StemSame", title: "StemSame?" },
    });
    expect(state.sent.some((event) => event.channel === IPC_CHANNELS.libraryChanged)).toBe(true);
  });

  it("schedules the cloud-delete retry check after trash items, delete and empty", async () => {
    const spy = vi.spyOn(VaultTrash.prototype, "pendingCloudRetryCount").mockResolvedValue(0);
    try {
      spy.mockClear();
      await handler(IPC_CHANNELS.trashItems)([], undefined);
      expect(spy).toHaveBeenCalled();

      spy.mockClear();
      await handler(IPC_CHANNELS.trashDelete)("33333333-3333-4333-8333-333333333333");
      expect(spy).toHaveBeenCalled();

      spy.mockClear();
      await handler(IPC_CHANNELS.trashEmpty)();
      expect(spy).toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  it("broadcasts a saved title when an upload keeps the old file name", async () => {
    const { setUploadHoldSource } = await import("../cloud/transfers/holds");
    await writeFile(join(vault, "UploadRename.mp4"), "video bytes");
    await writeFile(
      join(vault, ".kaipu", "UploadRename.json"),
      JSON.stringify({
        sidecarVersion: 2,
        assetId: "asset-upload-rename",
        title: "UploadRename",
      }),
    );
    setUploadHoldSource({
      isUploading: (workspaceId, _id, assetId) =>
        workspaceId === "ws-test" && assetId === "asset-upload-rename",
    });
    try {
      const rename = state.handle.get(IPC_CHANNELS.renameLocalRecording)!;
      state.sent.length = 0;
      const result = await rename(
        { sender: { id: 12 } },
        STAMP,
        "UploadRename",
        "asset-upload-rename",
        "Held Title",
      );
      expect(result).toMatchObject({ file: "kept-old-name", reason: "uploading" });
      expect(state.sent.some((event) => event.channel === IPC_CHANNELS.libraryChanged)).toBe(true);
    } finally {
      setUploadHoldSource(null);
    }
  });
});
