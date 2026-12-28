import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { TRASH_RETENTION_MS } from "@shared/types/library-trash";
import { EvictedFileError } from "./dataless";
import { LibraryVault, META_DIR, type Sidecar } from "./library-vault";
import { fixVault, scanVault } from "./vault-reconcile";
import {
  SimulatedCrash,
  VaultTrash,
  trashDirectoryExists,
  trashThumbnailPath,
  type TrashDeps,
  type TrashHooks,
  type TrashManifest,
} from "./vault-trash";

const T0 = 1_700_000_000_000;
const OLD = new Date("2020-01-02T03:04:05.006Z");
const DEVICE = "device-test";
const WS = "ws-test";

interface SeededFile {
  path: string;
  rel: string;
  bytes: Buffer;
  mtimeMs: number;
}

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "kaipu-trash-"));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function writeOld(path: string, bytes: Buffer | string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, bytes);
  await utimes(path, OLD, OLD);
}

async function filesUnder(dir: string): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) found.push(...(await filesUnder(path)));
    else found.push(path);
  }
  return found;
}

/**
 * A recording with every companion an item owns today (including the assets folder and the
 * cursor-track leftover), all stamped with an old mtime so a round trip must keep it.
 */
async function seedItem(
  dir: string,
  id = "Demo",
  assetId = `asset-${id}`,
  title = "Demo take",
): Promise<{ vault: LibraryVault; id: string; assetId: string; files: SeededFile[] }> {
  const vault = new LibraryVault(dir, WS);
  await mkdir(join(dir, META_DIR), { recursive: true });
  const media = Buffer.from(`media bytes of ${id}`);
  await writeOld(join(dir, `${id}.mp4`), media);
  const sidecar: Sidecar = {
    sidecarVersion: 2,
    assetId,
    title,
    createdAt: 1_700_000_000_000,
  };
  const paths = vault.companionPaths(id);
  const entries: [string, Buffer | string][] = [
    [paths.sidecar, JSON.stringify(sidecar)],
    [paths.thumbnail, `thumb of ${id}`],
    [paths.cursorTrack, "[]"],
    [paths.cursorTrackTemp, "temp track"],
    [paths.editSession, '{"version":1,"scene":{"items":[],"overlays":[]}}'],
    [
      paths.editMeta,
      JSON.stringify({
        sourceSizeBytes: media.length,
        sourceMtimeMs: OLD.getTime(),
        assetIds: [],
        savedAt: 1,
        exportedSavedAt: null,
      }),
    ],
    [paths.canvasDoc, '{"items":[]}'],
    [paths.textCache, '{"schemaVersion":1,"assets":{}}'],
    [paths.transcript, '{"schemaVersion":1,"segments":[]}'],
    [paths.webcam, `webcam bytes of ${id}`],
  ];
  for (const [path, content] of entries) await writeOld(path, content);
  const assetFile = join(paths.assetsDir, "slide.png");
  await writeOld(assetFile, `asset bytes of ${id}`);
  const all = [
    { path: join(dir, `${id}.mp4`), bytes: media },
    ...entries.map(([path, content]) => ({
      path,
      bytes: Buffer.isBuffer(content) ? content : Buffer.from(content),
    })),
    { path: assetFile, bytes: Buffer.from(`asset bytes of ${id}`) },
  ];
  const files: SeededFile[] = [];
  for (const file of all) {
    const info = await stat(file.path);
    files.push({
      path: file.path,
      rel: file.path
        .slice(dir.length + 1)
        .split("\\")
        .join("/"),
      bytes: file.bytes,
      mtimeMs: info.mtimeMs,
    });
  }
  return { vault, id, assetId, files };
}

function trashFor(vault: LibraryVault, extra: Partial<TrashDeps> = {}): VaultTrash {
  return new VaultTrash(vault, {
    deviceId: DEVICE,
    workspaceId: WS,
    now: () => T0,
    ...extra,
  });
}

async function expectFileSet(directory: string, files: SeededFile[], id = "Demo"): Promise<void> {
  for (const file of files) {
    const rel =
      id === "Demo"
        ? file.rel
        : file.rel.startsWith(".kaipu/")
          ? `.kaipu/${file.rel.slice(".kaipu/".length).replace(/^Demo/, id)}`
          : file.rel.replace(/^Demo/, id);
    const path = join(directory, ...rel.split("/"));
    expect(await readFile(path), rel).toEqual(file.bytes);
    expect((await stat(path)).mtimeMs, rel).toBe(file.mtimeMs);
  }
}

async function originalFilesGone(directory: string, files: SeededFile[]): Promise<void> {
  for (const file of files) {
    expect(await exists(join(directory, ...file.rel.split("/"))), file.rel).toBe(false);
  }
}

function entryFiles(directory: string, entryId: string, files: SeededFile[]): string[] {
  return files.map((file) => join(directory, META_DIR, "trash", entryId, ...file.rel.split("/")));
}

async function readManifestOnDisk(directory: string, entryId: string): Promise<TrashManifest> {
  return JSON.parse(
    await readFile(join(directory, META_DIR, "trash", entryId, "manifest.json"), "utf-8"),
  ) as TrashManifest;
}

describe("VaultTrash — round trip", () => {
  it("moves every companion and the assets folder into the entry and restores bytes and mtime", async () => {
    const dir = join(root, "vault");
    const { vault, id, assetId, files } = await seedItem(dir);
    const expectedBytes = files.reduce((sum, file) => sum + file.bytes.length, 0);
    const trash = trashFor(vault);

    const [outcome] = await trash.trashItems([{ id, assetId }]);
    expect(outcome).toMatchObject({ ok: true, id, assetId, entryId: expect.any(String) });
    const entryId = outcome!.entryId!;

    expect(await vault.list()).toEqual([]);
    await originalFilesGone(dir, files);
    const manifest = await readManifestOnDisk(dir, entryId);
    expect(manifest).toMatchObject({
      version: 1,
      state: "trashed",
      kind: "trash",
      deviceId: DEVICE,
      assetId,
      originalId: id,
      trashedAt: T0,
      bytes: expectedBytes,
      title: "Demo take",
      mediaKind: "recording",
    });
    const expectedOriginalPaths = [
      `Demo.mp4`,
      ...Object.values(vault.companionPaths("Demo")).map((path) =>
        path
          .slice(dir.length + 1)
          .split("\\")
          .join("/"),
      ),
    ];
    expect(manifest.originalPaths).toEqual(expectedOriginalPaths);
    for (const file of entryFiles(dir, entryId, files)) {
      expect(await exists(file), file).toBe(true);
    }
    for (const file of files) {
      const entryFile = join(dir, META_DIR, "trash", entryId, ...file.rel.split("/"));
      expect(await readFile(entryFile)).toEqual(file.bytes);
      expect((await stat(entryFile)).mtimeMs).toBe(file.mtimeMs);
    }

    const listed = await trash.list();
    expect(listed).toEqual([
      {
        entryId,
        assetId,
        originalId: id,
        title: "Demo take",
        mediaKind: "recording",
        bytes: expectedBytes,
        trashedAt: T0,
        expiresAt: T0 + TRASH_RETENTION_MS,
      },
    ]);

    const [restored] = await trash.restoreEntries([entryId]);
    expect(restored).toMatchObject({
      entryId,
      ok: true,
      id,
      assetId,
      renamed: false,
    });
    expect(await exists(join(dir, META_DIR, "trash", entryId))).toBe(false);
    await expectFileSet(dir, files);
    expect(await vault.list()).toHaveLength(1);
    expect((await vault.list())[0]).toMatchObject({ id, assetId });
  });

  it("list() is empty and makes no folder when no Trash exists yet", async () => {
    const dir = join(root, "empty-vault");
    await mkdir(dir, { recursive: true });
    const trash = trashFor(new LibraryVault(dir, WS));
    expect(await trash.list()).toEqual([]);
    expect(await trash.purgeExpired(T0)).toEqual([]);
    expect(await trash.recover()).toEqual([]);
    expect(await trashDirectoryExists(dir)).toBe(false);
  });
});

describe("VaultTrash — crash recovery", () => {
  function trashCrashHook(crashAt: number): TrashHooks {
    let moves = 0;
    return {
      after(step) {
        if (crashAt === 0 && step === "manifest-moving") throw new SimulatedCrash(step);
        if (step === "media-moved" || step === "companion-moved") {
          moves += 1;
          if (crashAt > 0 && moves === crashAt) throw new SimulatedCrash(step);
        }
      },
    };
  }

  it("after a crash before the media moves, recovery rolls back to a whole live item", async () => {
    const dir = join(root, "rollback");
    const { vault, id, assetId, files } = await seedItem(dir);
    const trash = trashFor(vault, { hooks: trashCrashHook(0) });
    await expect(trash.trashItems([{ id, assetId }])).rejects.toBeInstanceOf(SimulatedCrash);

    const recover = trashFor(vault);
    expect(await recover.recover()).toHaveLength(1);
    expect(await trashDirectoryExists(dir)).toBe(true);
    expect(await readdir(join(dir, META_DIR, "trash"))).toEqual([]);
    await expectFileSet(dir, files);
    expect(await vault.list()).toHaveLength(1);
  });

  it.each(Array.from({ length: 12 }, (_, index) => index + 1))(
    "after a crash following trash move %i, recovery leaves the item whole in Trash",
    async (crashAt) => {
      const dir = join(root, `trash-crash-${crashAt}`);
      const { vault, id, assetId, files } = await seedItem(dir);
      const trash = trashFor(vault, { hooks: trashCrashHook(crashAt) });
      await expect(trash.trashItems([{ id, assetId }])).rejects.toBeInstanceOf(SimulatedCrash);

      const recover = trashFor(vault);
      expect(await recover.recover()).toHaveLength(1);
      const listed = await recover.list();
      expect(listed).toHaveLength(1);
      const entryId = listed[0]!.entryId;
      expect(await readManifestOnDisk(dir, entryId)).toMatchObject({ state: "trashed" });
      await originalFilesGone(dir, files);
      for (const file of files) {
        expect(
          await exists(join(dir, META_DIR, "trash", entryId, ...file.rel.split("/"))),
          file.rel,
        ).toBe(true);
      }
      expect(await vault.list()).toEqual([]);
    },
  );

  it("after a crash following the trashed mark, recovery leaves the trashed entry alone", async () => {
    const dir = join(root, "crash-trashed-mark");
    const { vault, id, assetId } = await seedItem(dir);
    const trash = trashFor(vault, {
      hooks: {
        after(step) {
          if (step === "manifest-trashed") throw new SimulatedCrash(step);
        },
      },
    });
    await expect(trash.trashItems([{ id, assetId }])).rejects.toBeInstanceOf(SimulatedCrash);

    const recover = trashFor(vault);
    expect(await recover.recover()).toEqual([]);
    expect(await recover.list()).toHaveLength(1);
  });

  function restoreCrashHook(crashAt: number): TrashHooks {
    let moves = 0;
    return {
      after(step) {
        if (crashAt === 0 && step === "manifest-restoring") throw new SimulatedCrash(step);
        if (step === "restore-file-moved" || step === "restore-media-moved") {
          moves += 1;
          if (crashAt > 0 && moves === crashAt) throw new SimulatedCrash(step);
        }
      },
    };
  }

  it.each(Array.from({ length: 13 }, (_, index) => index))(
    "after a crash following restore move %i, recovery rolls back or finishes so the item is in one place",
    async (crashAt) => {
      const dir = join(root, `restore-crash-${crashAt}`);
      const { vault, id, assetId, files } = await seedItem(dir);
      const entryId = (await trashFor(vault).trashItems([{ id, assetId }]))[0]!.entryId!;
      const restore = trashFor(vault, { hooks: restoreCrashHook(crashAt) });
      await expect(restore.restoreEntries([entryId])).rejects.toBeInstanceOf(SimulatedCrash);

      const recover = trashFor(vault);
      await recover.recover();
      if (crashAt < 12) {
        // Before the media moved (commit): rolled back to a whole trashed entry.
        expect(await recover.list()).toHaveLength(1);
        expect(await vault.list()).toEqual([]);
        expect(await readManifestOnDisk(dir, entryId)).toMatchObject({ state: "trashed" });
        expect((await readManifestOnDisk(dir, entryId)).restoreId).toBeUndefined();
        for (const file of files) {
          expect(
            await exists(join(dir, META_DIR, "trash", entryId, ...file.rel.split("/"))),
            file.rel,
          ).toBe(true);
        }
      } else {
        // After the media moved: committed; the restore finishes and removes the entry.
        expect(await recover.list()).toEqual([]);
        expect(await exists(join(dir, META_DIR, "trash", entryId))).toBe(false);
        await expectFileSet(dir, files);
        expect(await vault.list()).toHaveLength(1);
      }
    },
  );
});

describe("VaultTrash — name collisions and already-live", () => {
  it("uses the next free stem when the original name is taken, leaving the other item untouched", async () => {
    const dir = join(root, "name-taken");
    const { vault, id, assetId, files } = await seedItem(dir);
    const trash = trashFor(vault);
    const entryId = (await trash.trashItems([{ id, assetId }]))[0]!.entryId!;
    const other = await seedItem(dir, id, "other-asset", "Other take");

    const [restored] = await trash.restoreEntries([entryId]);
    expect(restored).toMatchObject({
      ok: true,
      id: "Demo (2)",
      assetId,
      renamed: true,
    });
    await expectFileSet(dir, files, "Demo (2)");
    for (const file of other.files) {
      expect(await readFile(file.path)).toEqual(file.bytes);
    }
    const items = await vault.list();
    expect(items.find((item) => item.assetId === "other-asset")).toMatchObject({ id: "Demo" });
    expect(items.find((item) => item.assetId === assetId)).toMatchObject({ id: "Demo (2)" });
  });

  it("refuses with already-live when the asset id is live again and keeps the entry", async () => {
    const dir = join(root, "already-live");
    const { vault, id, assetId } = await seedItem(dir);
    const trash = trashFor(vault);
    const entryId = (await trash.trashItems([{ id, assetId }]))[0]!.entryId!;

    const copyId = await vault.reserveIncoming("Copy", {
      sidecarVersion: 2,
      assetId,
      title: "Copy",
    });
    await writeFile(join(dir, `${copyId}.mp4`), "live copy");

    const [restored] = await trash.restoreEntries([entryId]);
    expect(restored).toEqual({ entryId, ok: false, reason: "already-live" });
    expect(await exists(join(dir, META_DIR, "trash", entryId))).toBe(true);
    expect(await trash.list()).toHaveLength(1);
  });
});

describe("VaultTrash — skip reasons", () => {
  async function expectSkip(
    dir: string,
    setup: (vault: LibraryVault) => Promise<void> | void,
    deps: Partial<TrashDeps> = {},
    ref?: (seeded: { id: string; assetId: string }) => {
      id: string;
      assetId: string;
      workspaceId?: string;
    },
    expected: string = "",
  ): Promise<void> {
    const seeded = await seedItem(dir);
    await setup(seeded.vault);
    const trash = trashFor(seeded.vault, deps);
    const [outcome] = await trash.trashItems([
      ref ? ref(seeded) : { id: seeded.id, assetId: seeded.assetId },
    ]);
    expect(outcome).toMatchObject({ ok: false, reason: expected });
    // Nothing moved.
    for (const file of seeded.files) {
      expect(await exists(file.path), file.rel).toBe(true);
    }
    expect(await trash.list()).toEqual([]);
  }

  it("evicted: media, companion or assets file offloaded in a synced workspace", async () => {
    const dir = join(root, "skip-evicted");
    const seeded = await seedItem(dir);
    const media = join(dir, "Demo.mp4");
    const assetsFile = join(seeded.vault.companionPaths("Demo").assetsDir, "slide.png");
    for (const evictedPath of [media, assetsFile]) {
      const synced = new LibraryVault(
        dir,
        WS,
        undefined,
        async (paths) => new Set(paths.filter((path) => path === evictedPath)),
      );
      const [outcome] = await trashFor(synced).trashItems([
        { id: seeded.id, assetId: seeded.assetId },
      ]);
      expect(outcome).toMatchObject({ ok: false, reason: "evicted" });
    }
    const stillThere = await seedItem(dir, "Alive", "asset-Alive");
    for (const file of stillThere.files) expect(await exists(file.path)).toBe(true);
  });

  it("shared-companions: a legacy sibling owns one of the item's companion paths", async () => {
    const dir = join(root, "skip-shared");
    await expectSkip(
      dir,
      async () => {
        await writeOld(join(dir, "Demo.edit.mp4"), "legacy sibling");
      },
      {},
      undefined,
      "shared-companions",
    );
  });

  it("open-in-editor: an editor session holds the item", async () => {
    await expectSkip(
      join(root, "skip-editor"),
      () => {},
      { isOpenInEditor: () => true },
      undefined,
      "open-in-editor",
    );
  });

  it("exporting: an export is streaming the item", async () => {
    await expectSkip(
      join(root, "skip-export"),
      () => {},
      { isExporting: () => true },
      undefined,
      "exporting",
    );
  });

  it("recording: a take is in progress", async () => {
    await expectSkip(
      join(root, "skip-recording"),
      () => {},
      { isRecording: () => true },
      undefined,
      "recording",
    );
  });

  it("dragging: the item was dragged within the settle window", async () => {
    await expectSkip(
      join(root, "skip-drag"),
      () => {},
      { draggedJustNow: () => true },
      undefined,
      "dragging",
    );
  });

  it("used-by-project: another item's edit project joins the recording", async () => {
    const dir = join(root, "skip-project");
    const seeded = await seedItem(dir);
    const vault = seeded.vault;
    const session = join(dir, META_DIR, "Other.edit.json");
    await writeOld(
      session,
      JSON.stringify({
        version: 2,
        scene: {
          items: [],
          overlays: [],
          sources: [
            {
              id: "src-1",
              assetId: seeded.assetId,
              title: "Demo take",
              offset: 0,
              durationSeconds: 3,
              width: 100,
              height: 100,
            },
          ],
        },
      }),
    );
    const [outcome] = await trashFor(vault).trashItems([
      { id: seeded.id, assetId: seeded.assetId },
    ]);
    expect(outcome).toMatchObject({ ok: false, reason: "used-by-project" });
    for (const file of seeded.files) expect(await exists(file.path)).toBe(true);
  });

  it("not-found: an unknown asset id", async () => {
    await expectSkip(
      join(root, "skip-missing"),
      () => {},
      {},
      () => ({ id: "Nope", assetId: "missing" }),
      "not-found",
    );
  });

  it("foreign-workspace: the request names another workspace", async () => {
    await expectSkip(
      join(root, "skip-foreign"),
      () => {},
      {},
      (seeded) => ({ id: seeded.id, assetId: seeded.assetId, workspaceId: "ws-other" }),
      "foreign-workspace",
    );
  });

  it("restore refuses evicted files in the entry", async () => {
    const dir = join(root, "restore-evicted");
    const { vault, id, assetId } = await seedItem(dir);
    const entryId = (await trashFor(vault).trashItems([{ id, assetId }]))[0]!.entryId!;
    const evictedPath = join(dir, META_DIR, "trash", entryId, "Demo.mp4");
    const synced = new LibraryVault(
      dir,
      WS,
      undefined,
      async (paths) => new Set(paths.filter((path) => path === evictedPath)),
    );
    const [outcome] = await trashFor(synced).restoreEntries([entryId]);
    expect(outcome).toEqual({ entryId, ok: false, reason: "evicted" });
    expect(await exists(evictedPath)).toBe(true);
  });
});

describe("VaultTrash — rename race", () => {
  it("retries once when the item is renamed between resolving and locking, and trashes the new id", async () => {
    const dir = join(root, "rename-race");
    const { vault, id, assetId } = await seedItem(dir);
    const original = vault.resolveAssetId.bind(vault);
    let first = true;
    vi.spyOn(vault, "resolveAssetId").mockImplementation(async (requested, kind) => {
      const resolved = await original(requested, kind);
      if (first && resolved !== null) {
        first = false;
        const renamed = await vault.renameItem({ id: resolved, assetId: requested }, "Renamed");
        expect(renamed.file).toBe("renamed");
      }
      return resolved;
    });

    const [outcome] = await trashFor(vault).trashItems([{ id, assetId }]);
    expect(outcome).toMatchObject({ ok: true, id: "Renamed", assetId });
    const manifest = await readManifestOnDisk(dir, outcome!.entryId!);
    expect(manifest.originalId).toBe("Renamed");
    expect(await exists(join(dir, "Renamed.mp4"))).toBe(false);
    expect(await exists(join(dir, "Demo.mp4"))).toBe(false);
    expect(await exists(join(dir, META_DIR, "trash", outcome!.entryId!, "Renamed.mp4"))).toBe(true);
  });
});

describe("VaultTrash — purge, permanent delete and empty", () => {
  it("keeps an entry at 29d23h and purges it at 30d", async () => {
    const dir = join(root, "purge-age");
    const { vault, id, assetId } = await seedItem(dir);
    const trash = trashFor(vault);
    const entryId = (await trash.trashItems([{ id, assetId }]))[0]!.entryId!;
    const entryDir = join(dir, META_DIR, "trash", entryId);

    expect(await trash.purgeExpired(T0 + TRASH_RETENTION_MS - 60 * 60 * 1000)).toEqual([]);
    expect(await exists(entryDir)).toBe(true);
    expect(await trash.list()).toHaveLength(1);

    expect(await trash.purgeExpired(T0 + TRASH_RETENTION_MS)).toEqual([entryId]);
    expect(await exists(entryDir)).toBe(false);
    expect(await trash.list()).toEqual([]);
  });

  it("purges leftover immediate-delete entries of this device, not another device's", async () => {
    const dir = join(root, "purge-immediate");
    const { vault, id, assetId } = await seedItem(dir);
    const crashing = trashFor(vault, {
      hooks: {
        after(step) {
          if (step === "manifest-trashed") throw new SimulatedCrash(step);
        },
      },
    });
    await expect(crashing.trashItems([{ id, assetId }], "immediate-delete")).rejects.toBeInstanceOf(
      SimulatedCrash,
    );
    const mine = (await trashFor(vault).list()).length; // not listed: immediate-delete entries are hidden
    expect(mine).toBe(0);
    const trashRoot = join(dir, META_DIR, "trash");
    const selfEntries = (await readdir(trashRoot)).filter((name) => name !== "");
    expect(selfEntries).toHaveLength(1);

    const foreignId = "11111111-1111-4111-8111-111111111111";
    const foreignDir = join(trashRoot, foreignId);
    await mkdir(foreignDir, { recursive: true });
    const foreignManifest: TrashManifest = {
      version: 1,
      state: "trashed",
      kind: "immediate-delete",
      deviceId: "another-device",
      assetId: "foreign-asset",
      originalId: "Foreign",
      originalPaths: ["Foreign.mp4"],
      trashedAt: T0,
      bytes: 1,
      title: "Foreign",
      mediaKind: "recording",
    };
    await writeFile(join(foreignDir, "manifest.json"), JSON.stringify(foreignManifest));

    const purged = await trashFor(vault).purgeExpired(T0);
    expect(purged).toEqual(selfEntries);
    expect(await exists(foreignDir)).toBe(true);
  });

  it("a corrupt manifest is never purged, listed, emptied or deleted", async () => {
    const dir = join(root, "corrupt");
    await mkdir(join(dir, META_DIR, "trash"), { recursive: true });
    const entryId = "22222222-2222-4222-8222-222222222222";
    const entryDir = join(dir, META_DIR, "trash", entryId);
    await mkdir(entryDir, { recursive: true });
    await writeFile(join(entryDir, "manifest.json"), "{ not json");
    await writeFile(join(entryDir, "Demo.mp4"), "user data");
    const trash = trashFor(new LibraryVault(dir, WS));

    expect(await trash.list()).toEqual([]);
    expect(await trash.deleteEntry(entryId)).toEqual({ ok: false, reason: "unreadable" });
    expect(await trash.empty()).toEqual({ deleted: 0, skipped: 1 });
    expect(await trash.purgeExpired(T0 + 100 * TRASH_RETENTION_MS)).toEqual([]);
    expect(await trash.recover()).toEqual([]);
    expect(await readFile(join(entryDir, "manifest.json"), "utf-8")).toBe("{ not json");
    expect(await readFile(join(entryDir, "Demo.mp4"), "utf-8")).toBe("user data");
  });

  it("leaves another device's moving entry untouched at recovery", async () => {
    const dir = join(root, "foreign-moving");
    await mkdir(join(dir, META_DIR, "trash"), { recursive: true });
    const entryId = "33333333-3333-4333-8333-333333333333";
    const entryDir = join(dir, META_DIR, "trash", entryId);
    await mkdir(entryDir, { recursive: true });
    const manifest: TrashManifest = {
      version: 1,
      state: "moving",
      kind: "trash",
      deviceId: "another-device",
      assetId: "asset-foreign",
      originalId: "Foreign",
      originalPaths: ["Foreign.mp4"],
      trashedAt: T0,
      bytes: 5,
      title: "Foreign",
      mediaKind: "recording",
    };
    await writeFile(join(entryDir, "manifest.json"), JSON.stringify(manifest));
    await writeFile(join(entryDir, "Foreign.mp4"), "bytes");

    const trash = trashFor(new LibraryVault(dir, WS));
    expect(await trash.recover()).toEqual([]);
    expect(JSON.parse(await readFile(join(entryDir, "manifest.json"), "utf-8"))).toEqual(manifest);
    expect(await readFile(join(entryDir, "Foreign.mp4"), "utf-8")).toBe("bytes");
  });

  it("deleteEntry deletes one trashed entry and empty deletes the rest", async () => {
    const dir = join(root, "delete-empty");
    const first = await seedItem(dir, "One", "asset-One");
    const second = await seedItem(dir, "Two", "asset-Two");
    const trash = trashFor(first.vault);
    const one = (await trash.trashItems([{ id: "One", assetId: "asset-One" }]))[0]!.entryId!;
    const two = (await trash.trashItems([{ id: "Two", assetId: "asset-Two" }]))[0]!.entryId!;
    expect(second.id).toBe("Two");
    expect(await trash.list()).toHaveLength(2);

    expect(await trash.deleteEntry(one)).toEqual({ ok: true });
    expect(await exists(join(dir, META_DIR, "trash", one))).toBe(false);
    expect(await trash.deleteEntry(one)).toEqual({ ok: false, reason: "not-found" });

    expect(await trash.empty()).toEqual({ deleted: 1, skipped: 0 });
    expect(await exists(join(dir, META_DIR, "trash", two))).toBe(false);
    expect(await trash.list()).toEqual([]);
    expect(await vaultOrEmpty(dir)).toEqual([]);
  });

  async function vaultOrEmpty(dir: string): Promise<unknown[]> {
    return new LibraryVault(dir, WS).list();
  }
});

describe("VaultTrash — reconcile and media", () => {
  it("the Trash folder survives a reconcile without findings or changed files", async () => {
    const dir = join(root, "reconcile");
    const { vault, id, assetId, files } = await seedItem(dir);
    const entryId = (await trashFor(vault).trashItems([{ id, assetId }]))[0]!.entryId!;
    const before = await Promise.all(
      (await filesUnder(join(dir, META_DIR, "trash"))).map(
        async (path) => [path, await readFile(path)] as const,
      ),
    );

    const scan = await scanVault({ directory: dir, cloud: "unknown" });
    expect(scan.findings).toEqual([]);
    const report = await fixVault(dir, { cloud: "unknown" });
    expect(report.fixed).toBe(0);
    expect(report.movedToOrphans).toBe(0);
    const after = await Promise.all(
      (await filesUnder(join(dir, META_DIR, "trash"))).map(
        async (path) => [path, await readFile(path)] as const,
      ),
    );
    expect(after).toEqual(before);
    expect(before.some(([path]) => path.includes(entryId))).toBe(true);
    expect(files).toHaveLength(12);
  });

  it("trashThumbnailPath serves the thumbnail, or the PNG for a screenshot without one", async () => {
    const dir = join(root, "thumb");
    const video = await seedItem(dir, "Clip", "asset-Clip");
    const trash = trashFor(video.vault);
    const videoEntry = (await trash.trashItems([{ id: "Clip", assetId: "asset-Clip" }]))[0]!
      .entryId!;
    expect(await trashThumbnailPath(video.vault, videoEntry)).toBe(
      join(dir, META_DIR, "trash", videoEntry, META_DIR, "Clip.jpg"),
    );

    await writeOld(join(dir, "Shot.png"), "png bytes");
    await writeOld(
      join(dir, META_DIR, "Shot.json"),
      JSON.stringify({ sidecarVersion: 2, assetId: "asset-Shot", title: "Shot" }),
    );
    const shotEntry = (await trash.trashItems([{ id: "Shot", assetId: "asset-Shot" }]))[0]!
      .entryId!;
    expect(await trashThumbnailPath(video.vault, shotEntry)).toBe(
      join(dir, META_DIR, "trash", shotEntry, "Shot.png"),
    );
    expect(await trashThumbnailPath(video.vault, "not-a-uuid")).toBeNull();
    expect(
      await trashThumbnailPath(video.vault, "44444444-4444-4444-8444-444444444444"),
    ).toBeNull();
  });

  it("trashThumbnailPath refuses symlinks and reports an evicted manifest", async () => {
    const dir = join(root, "thumb-safety");
    const { vault, id, assetId } = await seedItem(dir, "Clip", "asset-Clip");
    const entryId = (await trashFor(vault).trashItems([{ id, assetId }]))[0]!.entryId!;
    const other = join(root, "outside.jpg");
    await writeFile(other, "outside");
    const thumb = join(dir, META_DIR, "trash", entryId, META_DIR, "Clip.jpg");
    await rm(thumb);
    await symlink(other, thumb);
    expect(await trashThumbnailPath(vault, entryId)).toBeNull();

    const manifestPath = join(dir, META_DIR, "trash", entryId, "manifest.json");
    const evictedVault = new LibraryVault(
      dir,
      WS,
      undefined,
      async (paths) => new Set(paths.filter((path) => path === manifestPath)),
    );
    await expect(trashThumbnailPath(evictedVault, entryId)).rejects.toBeInstanceOf(
      EvictedFileError,
    );
  });
});
