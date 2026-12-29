import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { shell } from "electron";
import { IPC_CHANNELS } from "@shared/types/ipc";

const state = vi.hoisted(() => ({
  dir: "",
  evicted: new Set<string>(),
  handle: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
  on: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
  /** Whether the poster loads as a drag icon (the real one is empty without a file). */
  iconPresent: false,
  /** Every set of paths the eviction probe was asked about. */
  probed: [] as string[][],
  /** The active workspace's scratch folder; null is a workspace that is not synced. */
  scratch: null as string | null,
  /** Whether the drag icon came from the placeholder buffer instead of the poster path. */
  iconFrom: [] as string[],
}));

vi.mock("electron", () => ({
  app: { getPath: () => state.dir, on: () => {} },
  ipcMain: {
    handle: (channel: string, fn: (event: unknown, ...args: unknown[]) => unknown) =>
      state.handle.set(channel, fn),
    on: (channel: string, fn: (event: unknown, ...args: unknown[]) => unknown) =>
      state.on.set(channel, fn),
  },
  BrowserWindow: { getAllWindows: () => [], fromWebContents: () => null },
  dialog: { showOpenDialog: vi.fn(), showMessageBox: vi.fn() },
  nativeImage: {
    createFromPath: () => {
      state.iconFrom.push("poster");
      return { isEmpty: () => !state.iconPresent, resize: () => ({}) };
    },
    createFromBuffer: () => {
      state.iconFrom.push("placeholder");
      return { isEmpty: () => false, resize: () => ({}) };
    },
  },
  shell: { openPath: vi.fn(async () => ""), showItemInFolder: vi.fn() },
}));
vi.mock("../infrastructure/settings-store", () => ({ getAppSettings: () => ({ locale: "en" }) }));
vi.mock("../workspaces", () => ({
  workspaceFolders: () => [],
  activeWorkspace: () => ({ id: "ws-test", path: join(state.dir, "vault") }),
  onActiveWorkspaceCommitted: () => {},
  activeEvictionProbe: () => (paths: string[]) => {
    state.probed.push(paths);
    return Promise.resolve(new Set(paths.filter((path) => state.evicted.has(path))));
  },
  activeStagingDir: () => join(state.dir, "scratch"),
  activeScratch: () => state.scratch,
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

import { dragLedger } from "./drag-ledger";
import { registerLibraryVaultHandlers } from "./index";

/** The workspace stamp the preload sends first on every item-scoped call. */
const STAMP = { workspaceId: "ws-test", generation: 1 };
const EVENT = {};

function handler(channel: string): (event: unknown, ...args: unknown[]) => Promise<unknown> {
  const fn = state.handle.get(channel);
  if (!fn) throw new Error(`no handler registered for ${channel}`);
  return async (...args) => fn(...args);
}

describe("library IPC — openLocalRecording and localRecordingPath (NIW2-669)", () => {
  let vault: string;

  beforeAll(async () => {
    state.dir = await mkdtemp(join(tmpdir(), "kaipu-ipc-local-file-"));
    vault = join(state.dir, "vault");
    await mkdir(vault, { recursive: true });
    await writeFile(join(vault, "item-1.mp4"), "video");
    await writeFile(join(vault, "shot-1.png"), "png");
    await writeFile(join(vault, "gif-1.gif"), "gif");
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
    state.evicted.clear();
    state.probed.length = 0;
    state.iconPresent = false;
    state.scratch = null;
    state.iconFrom.length = 0;
    vi.mocked(shell.openPath).mockClear();
    vi.mocked(shell.openPath).mockResolvedValue("");
  });

  it("openLocalRecording opens the vault file for the id with the default app", async () => {
    await handler(IPC_CHANNELS.openLocalRecording)(EVENT, STAMP, "item-1");

    expect(shell.openPath).toHaveBeenCalledTimes(1);
    expect(shell.openPath).toHaveBeenCalledWith(join(vault, "item-1.mp4"));
  });

  it("openLocalRecording throws the OS error when openPath returns one", async () => {
    vi.mocked(shell.openPath).mockResolvedValueOnce("No application knows how to open this file");

    await expect(handler(IPC_CHANNELS.openLocalRecording)(EVENT, STAMP, "item-1")).rejects.toThrow(
      "No application knows how to open this file",
    );
  });

  it("openLocalRecording refuses an evicted file in a synced workspace: opening it would download it", async () => {
    state.evicted.add(join(vault, "item-1.mp4"));

    await expect(handler(IPC_CHANNELS.openLocalRecording)(EVENT, STAMP, "item-1")).rejects.toThrow(
      "Not downloaded",
    );
    expect(shell.openPath).not.toHaveBeenCalled();
  });

  it("openLocalRecording refuses an unknown id without calling openPath", async () => {
    await expect(handler(IPC_CHANNELS.openLocalRecording)(EVENT, STAMP, "missing")).rejects.toThrow(
      "no local recording",
    );
    expect(shell.openPath).not.toHaveBeenCalled();
  });

  it("localRecordingPath returns the absolute path of a local item", async () => {
    await expect(handler(IPC_CHANNELS.localRecordingPath)(EVENT, STAMP, "item-1")).resolves.toBe(
      join(vault, "item-1.mp4"),
    );
  });

  it("localRecordingPath and openLocalRecording pick the right extension for a screenshot and a GIF", async () => {
    await expect(handler(IPC_CHANNELS.localRecordingPath)(EVENT, STAMP, "shot-1")).resolves.toBe(
      join(vault, "shot-1.png"),
    );
    await expect(handler(IPC_CHANNELS.localRecordingPath)(EVENT, STAMP, "gif-1")).resolves.toBe(
      join(vault, "gif-1.gif"),
    );
    await handler(IPC_CHANNELS.openLocalRecording)(EVENT, STAMP, "shot-1");
    expect(shell.openPath).toHaveBeenLastCalledWith(join(vault, "shot-1.png"));
    await handler(IPC_CHANNELS.openLocalRecording)(EVENT, STAMP, "gif-1");
    expect(shell.openPath).toHaveBeenLastCalledWith(join(vault, "gif-1.gif"));
  });

  it("localRecordingPath returns null for an unknown id", async () => {
    await expect(
      handler(IPC_CHANNELS.localRecordingPath)(EVENT, STAMP, "missing"),
    ).resolves.toBeNull();
  });

  it("both handlers refuse ids that name a path outside the vault", async () => {
    await expect(
      handler(IPC_CHANNELS.localRecordingPath)(EVENT, STAMP, "../item-1"),
    ).resolves.toBeNull();
    await expect(
      handler(IPC_CHANNELS.openLocalRecording)(EVENT, STAMP, "../item-1"),
    ).rejects.toThrow("no local recording");
    expect(shell.openPath).not.toHaveBeenCalled();
  });

  it("refuses a symlink named like an item, so the app never opens its target", async () => {
    await writeFile(join(state.dir, "outside.txt"), "secret");
    await symlink(join(state.dir, "outside.txt"), join(vault, "linked.mp4"));
    await expect(
      handler(IPC_CHANNELS.localRecordingPath)(EVENT, STAMP, "linked"),
    ).resolves.toBeNull();
    await expect(handler(IPC_CHANNELS.openLocalRecording)(EVENT, STAMP, "linked")).rejects.toThrow(
      "no local recording",
    );
    expect(shell.openPath).not.toHaveBeenCalled();
  });

  it("refuses a directory named like an item", async () => {
    await mkdir(join(vault, "folder.mp4"));
    await expect(
      handler(IPC_CHANNELS.localRecordingPath)(EVENT, STAMP, "folder"),
    ).resolves.toBeNull();
    await expect(handler(IPC_CHANNELS.openLocalRecording)(EVENT, STAMP, "folder")).rejects.toThrow(
      "no local recording",
    );
    expect(shell.openPath).not.toHaveBeenCalled();
  });

  describe("startFileDrag in a synced workspace", () => {
    const startDrag = vi.fn();
    /**
     * Sends the drag and waits until the handler has asked the provider. A drag that goes ahead
     * is awaited by its own effect (`startDrag` called). A refusal has no effect to wait for: it
     * returns right after the probe answers, in the microtasks that `setImmediate` runs after.
     */
    async function drag(id: string, outcome: "starts" | "refused" = "starts"): Promise<void> {
      const fn = state.on.get(IPC_CHANNELS.startFileDrag);
      if (!fn) throw new Error("no listener registered for startFileDrag");
      state.probed.length = 0;
      fn({ sender: { startDrag } }, STAMP, id);
      await vi.waitFor(() => expect(state.probed.length).toBeGreaterThan(0));
      if (outcome === "starts") await vi.waitFor(() => expect(startDrag).toHaveBeenCalled());
      else await new Promise((resolve) => setImmediate(resolve));
    }
    beforeEach(() => {
      startDrag.mockClear();
      state.iconPresent = true;
    });

    it("starts the drag of a file the provider holds locally (the control for the two refusals)", async () => {
      await drag("item-1");
      expect(startDrag).toHaveBeenCalledTimes(1);
    });

    it("stops the drag of an evicted file: a copy of it would download it", async () => {
      state.evicted.add(join(vault, "item-1.mp4"));
      await drag("item-1", "refused");
      expect(startDrag).not.toHaveBeenCalled();
    });

    it("drags a file whose poster alone is offloaded, with a placeholder icon: the poster is never read", async () => {
      state.evicted.add(join(vault, ".kaipu", "item-1.jpg"));
      await drag("item-1");
      expect(startDrag).toHaveBeenCalledTimes(1);
      expect(state.iconFrom).toEqual(["placeholder"]);
    });

    describe("with the workspace's scratch folder (the synced branch)", () => {
      let scratchRoot: string;
      let dragRoot: string;
      beforeEach(() => {
        scratchRoot = join(state.dir, "workspace-scratch", "ws-test");
        dragRoot = join(scratchRoot, "drag");
        state.scratch = scratchRoot;
      });

      /** Like `drag`, with the item's title the renderer sends. */
      async function dragNamed(id: string, name?: string): Promise<void> {
        const fn = state.on.get(IPC_CHANNELS.startFileDrag);
        if (!fn) throw new Error("no listener registered for startFileDrag");
        state.probed.length = 0;
        fn({ sender: { startDrag } }, STAMP, id, name);
        await vi.waitFor(() => expect(startDrag).toHaveBeenCalled());
      }

      it("drags a named copy that lives under the scratch root, never the vault file", async () => {
        await dragNamed("item-1", "My clip");
        const dragged = startDrag.mock.calls[0]![0].file as string;
        expect(dragged.startsWith(dragRoot)).toBe(true);
        expect(dragged).not.toBe(join(vault, "item-1.mp4"));
        expect(await readFile(dragged, "utf-8")).toBe("video");
      });

      it("records the copy's folder in the drag ledger so a move can wait and clean it", async () => {
        const record = vi.spyOn(dragLedger, "record");
        try {
          await dragNamed("item-1", "Ledger clip");
          const dragged = startDrag.mock.calls[0]![0].file as string;
          expect(record).toHaveBeenCalledWith({
            workspaceId: "ws-test",
            itemId: "item-1",
            dir: dirname(dragged),
          });
        } finally {
          record.mockRestore();
        }
      });

      it("drags a copy even when the renderer sends no name (the GIF viewer)", async () => {
        await dragNamed("gif-1");
        const dragged = startDrag.mock.calls[0]![0].file as string;
        expect(dragged.startsWith(dragRoot)).toBe(true);
        expect(basename(dragged)).toBe("gif-1.gif");
      });

      it("refuses the drag when the scratch folder cannot be created: never the original", async () => {
        const errors = vi.spyOn(console, "error").mockImplementation(() => {});
        // A FILE where the drag folder must be: mkdir fails.
        await rm(dragRoot, { recursive: true, force: true });
        await mkdir(scratchRoot, { recursive: true });
        await writeFile(dragRoot, "in the way");
        try {
          const fn = state.on.get(IPC_CHANNELS.startFileDrag)!;
          fn({ sender: { startDrag } }, STAMP, "item-1", "My clip");
          await vi.waitFor(() => expect(errors).toHaveBeenCalled());
          expect(startDrag).not.toHaveBeenCalled();
        } finally {
          errors.mockRestore();
          await rm(dragRoot, { force: true });
        }
      });
    });
  });
});
