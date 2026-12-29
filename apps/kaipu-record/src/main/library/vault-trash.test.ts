import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  access,
  chmod,
  copyFile,
  link,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";
import { TRASH_RETENTION_MS } from "@shared/types/library-trash";
import { withLock } from "./atomic-write";
import { EvictedFileError } from "./dataless";
import { withItemLock } from "./item-lock";
import { LibraryVault, META_DIR, NAMES_LOCK, type Sidecar } from "./library-vault";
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
const enforcesPermissions = process.platform !== "win32" && process.getuid?.() !== 0;
const trashedAt = (directory: string, entryId: string) =>
  join(directory, META_DIR, "trash", entryId);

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

async function writeRawEntry(
  directory: string,
  entryId: string,
  manifest: unknown,
  files: [string, string | Buffer][],
): Promise<string> {
  const entry = trashedAt(directory, entryId);
  await mkdir(entry, { recursive: true });
  await writeFile(join(entry, "manifest.json"), JSON.stringify(manifest));
  for (const [rel, bytes] of files) await writeOld(join(entry, ...rel.split("/")), bytes);
  return entry;
}

function validManifest(overrides: Partial<TrashManifest> = {}): TrashManifest {
  return {
    version: 1,
    state: "trashed",
    kind: "trash",
    deviceId: DEVICE,
    assetId: "asset-Demo",
    originalId: "Demo",
    originalPaths: ["Demo.mp4"],
    trashedAt: T0,
    bytes: 1,
    title: "Demo",
    mediaKind: "recording",
    ...overrides,
  };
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
    expect(await trash.recover()).toEqual({ touched: [], failed: [] });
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
    expect((await recover.recover()).touched).toHaveLength(1);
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
      expect((await recover.recover()).touched).toHaveLength(1);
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
    expect(await recover.recover()).toEqual({ touched: [], failed: [] });
    expect(await recover.list()).toHaveLength(1);
  });

  it("reports an entry whose recovery throws as failed, not touched", async () => {
    const dir = join(root, "recover-failed-entry");
    const { vault, id, assetId } = await seedItem(dir);
    const crash = trashFor(vault, {
      hooks: {
        after(step) {
          if (step === "media-moved") throw new SimulatedCrash(step);
        },
      },
    });
    await expect(crash.trashItems([{ id, assetId }])).rejects.toBeInstanceOf(SimulatedCrash);
    const entries = await readdir(join(dir, META_DIR, "trash"));
    const entryId = entries[0]!;
    const outside = join(root, "recover-failed-outside");
    await writeFile(outside, "outside");
    await symlink(outside, join(dir, "Demo.mp4"));

    expect(await trashFor(vault).recover()).toEqual({ touched: [], failed: [entryId] });
    expect(await exists(join(dir, META_DIR, "trash", entryId, "Demo.mp4"))).toBe(true);
    expect(await readFile(outside, "utf-8")).toBe("outside");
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

  it("reserved: a legacy reserved stem is skipped before moving anything", async () => {
    const dir = join(root, "skip-reserved");
    const seeded = await seedItem(dir, "Demo.edit", "asset-Demo.edit");
    const trash = trashFor(seeded.vault);
    const [outcome] = await trash.trashItems([{ id: seeded.id, assetId: seeded.assetId }]);
    expect(outcome).toMatchObject({
      id: seeded.id,
      assetId: seeded.assetId,
      ok: false,
      reason: "not-found",
    });
    for (const file of seeded.files) expect(await exists(file.path), file.rel).toBe(true);
    expect(await trash.list()).toEqual([]);
    expect(await exists(join(dir, META_DIR, "trash"))).toBe(false);
  });

  it("shared-companions: two media files on one stem are skipped before moving anything", async () => {
    const dir = join(root, "skip-two-media");
    const seeded = await seedItem(dir);
    await writeOld(join(dir, "Demo.png"), "png bytes");
    const trash = trashFor(seeded.vault);
    const [outcome] = await trash.trashItems([{ id: seeded.id, assetId: seeded.assetId }]);
    expect(outcome).toMatchObject({
      id: seeded.id,
      assetId: seeded.assetId,
      ok: false,
      reason: "shared-companions",
    });
    for (const file of seeded.files) expect(await exists(file.path), file.rel).toBe(true);
    expect(await readFile(join(dir, "Demo.png"), "utf-8")).toBe("png bytes");
    expect(await trash.list()).toEqual([]);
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

  it("used-by-project: an edit project with invalid JSON is treated as used", async () => {
    const dir = join(root, "skip-project-corrupt");
    const seeded = await seedItem(dir);
    const session = join(dir, META_DIR, "Other.edit.json");
    await writeOld(session, "{ not valid json");
    const [outcome] = await trashFor(seeded.vault).trashItems([
      { id: seeded.id, assetId: seeded.assetId },
    ]);
    expect(outcome).toMatchObject({
      id: seeded.id,
      assetId: seeded.assetId,
      ok: false,
      reason: "used-by-project",
    });
    for (const file of seeded.files) expect(await exists(file.path)).toBe(true);
  });

  it.each([
    ["null", "null"],
    ["array", "[]"],
    ["string", '"not an object"'],
  ])(
    "used-by-project: a project with non-object JSON (%s) is treated as used",
    async (label, raw) => {
      const dir = join(root, `skip-project-${label}`);
      const seeded = await seedItem(dir);
      await writeOld(join(dir, META_DIR, "Other.edit.json"), raw);
      const [outcome] = await trashFor(seeded.vault).trashItems([
        { id: seeded.id, assetId: seeded.assetId },
      ]);
      expect(outcome).toMatchObject({
        id: seeded.id,
        assetId: seeded.assetId,
        ok: false,
        reason: "used-by-project",
      });
      for (const file of seeded.files) expect(await exists(file.path)).toBe(true);
    },
  );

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

  it.skipIf(!enforcesPermissions)(
    "a failed immediate-delete removal after the trashed manifest never rolls back and leaves the entry for purge",
    async () => {
      const dir = join(root, "immediate-rm-fails");
      const { vault, id, assetId } = await seedItem(dir);
      const trashRoot = join(dir, META_DIR, "trash");
      let entryId = "";
      const failing = trashFor(vault, {
        hooks: {
          async after(step) {
            if (step !== "manifest-trashed") return;
            const [entry] = await readdir(trashRoot);
            entryId = entry!;
            await chmod(join(trashRoot, entryId), 0o555);
          },
        },
      });
      try {
        const [outcome] = await failing.trashItems([{ id, assetId }], "immediate-delete");
        expect(outcome).toEqual({ id, assetId, ok: false, reason: "failed" });
      } finally {
        await chmod(join(trashRoot, entryId), 0o755);
      }
      expect(await exists(join(trashRoot, entryId, "manifest.json"))).toBe(true);
      expect(await exists(join(trashRoot, entryId, "Demo.mp4"))).toBe(true);
      expect(await exists(join(dir, "Demo.mp4"))).toBe(false);
      expect(await exists(join(dir, META_DIR, "Demo.json"))).toBe(false);
      const manifest = await readManifestOnDisk(dir, entryId);
      expect(manifest).toMatchObject({ state: "trashed", kind: "immediate-delete" });
      expect(await trashFor(vault).list()).toEqual([]);

      expect(await trashFor(vault).purgeImmediateDeletes()).toEqual([entryId]);
      expect(await exists(join(trashRoot, entryId))).toBe(false);
      expect(await exists(join(dir, "Demo.mp4"))).toBe(false);
    },
  );

  it.skipIf(!enforcesPermissions)(
    "a partial immediate-delete removal keeps the manifest until the accounted files are gone",
    async () => {
      const dir = join(root, "immediate-rm-partial");
      const { vault, id, assetId } = await seedItem(dir);
      const trashRoot = join(dir, META_DIR, "trash");
      let entryId = "";
      const failing = trashFor(vault, {
        hooks: {
          async after(step) {
            if (step !== "manifest-trashed") return;
            const [entry] = await readdir(trashRoot);
            entryId = entry!;
            await chmod(join(trashRoot, entryId, META_DIR), 0o555);
          },
        },
      });
      try {
        const [outcome] = await failing.trashItems([{ id, assetId }], "immediate-delete");
        expect(outcome).toEqual({ id, assetId, ok: false, reason: "failed" });
      } finally {
        await chmod(join(trashRoot, entryId, META_DIR), 0o755);
      }
      expect(await exists(join(trashRoot, entryId, "Demo.mp4"))).toBe(false);
      expect(await exists(join(trashRoot, entryId, "manifest.json"))).toBe(true);
      const manifest = await readManifestOnDisk(dir, entryId);
      expect(manifest).toMatchObject({ state: "trashed", kind: "immediate-delete" });

      expect(await trashFor(vault).purgeImmediateDeletes()).toEqual([entryId]);
      expect(await exists(join(trashRoot, entryId))).toBe(false);
    },
  );

  it("purge cleans an empty manifest-less entry folder but leaves one with unidentified files", async () => {
    const dir = join(root, "missing-manifest");
    const trashRoot = join(dir, META_DIR, "trash");
    const emptyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const unknownId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    await mkdir(join(trashRoot, emptyId), { recursive: true });
    await mkdir(join(trashRoot, unknownId), { recursive: true });
    await writeFile(join(trashRoot, unknownId, "unknown.mp4"), "not in any manifest");

    const purged = await trashFor(new LibraryVault(dir, WS)).purgeImmediateDeletes();
    expect(purged).toEqual([emptyId]);
    expect(await exists(join(trashRoot, emptyId))).toBe(false);
    expect(await readFile(join(trashRoot, unknownId, "unknown.mp4"), "utf-8")).toBe(
      "not in any manifest",
    );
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
    expect(await trash.recover()).toEqual({ touched: [], failed: [] });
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
    expect(await trash.recover()).toEqual({ touched: [], failed: [] });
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

describe("VaultTrash — mid-move failures", () => {
  it("restore failure rolls the moved files back into the entry and the retry succeeds", async () => {
    const dir = join(root, "restore-fail-rollback");
    const { vault, id, assetId, files } = await seedItem(dir);
    const entryId = (await trashFor(vault).trashItems([{ id, assetId }]))[0]!.entryId!;
    const failing = trashFor(vault, {
      hooks: {
        after(step) {
          if (step === "restore-file-moved") {
            throw Object.assign(new Error("locked"), { code: "EACCES" });
          }
        },
      },
    });

    const [failed] = await failing.restoreEntries([entryId]);
    expect(failed).toEqual({ entryId, ok: false, reason: "failed" });
    expect(await failing.list()).toHaveLength(1);
    expect(await readManifestOnDisk(dir, entryId)).toMatchObject({ state: "trashed" });
    expect((await readManifestOnDisk(dir, entryId)).restoreId).toBeUndefined();
    for (const file of files) {
      expect(
        await exists(join(dir, META_DIR, "trash", entryId, ...file.rel.split("/"))),
        file.rel,
      ).toBe(true);
      expect(await exists(file.path), file.rel).toBe(false);
    }
    expect(await vault.list()).toEqual([]);

    const [retried] = await trashFor(vault).restoreEntries([entryId]);
    expect(retried).toMatchObject({ entryId, ok: true, id, assetId, renamed: false });
    await expectFileSet(dir, files);
  });

  it("a failed rollback leaves a restoring entry listed and retryable", async () => {
    const dir = join(root, "restore-rollback-fails");
    const { vault, id, assetId, files } = await seedItem(dir);
    const entryId = (await trashFor(vault).trashItems([{ id, assetId }]))[0]!.entryId!;
    let failRollback = true;
    const failing = trashFor(vault, {
      hooks: {
        after(step) {
          if (step === "restore-file-moved") {
            throw Object.assign(new Error("locked"), { code: "EACCES" });
          }
        },
      },
      renameFile: async (from, to) => {
        if (failRollback && to.includes(`${sep}.kaipu${sep}trash${sep}`)) {
          throw Object.assign(new Error("locked"), { code: "EBUSY" });
        }
        await rename(from, to);
      },
    });

    const [failed] = await failing.restoreEntries([entryId]);
    expect(failed).toEqual({ entryId, ok: false, reason: "failed" });
    expect(await failing.list()).toHaveLength(1);
    expect(await readManifestOnDisk(dir, entryId)).toMatchObject({
      state: "restoring",
      restoreId: id,
    });
    failRollback = false;

    const [retried] = await trashFor(vault).restoreEntries([entryId]);
    expect(retried).toMatchObject({ entryId, ok: true, id, assetId, renamed: false });
    await expectFileSet(dir, files);
    expect(await failing.list()).toEqual([]);
  });

  it.skipIf(!enforcesPermissions)(
    "a failing rm of the entry folder after a completed restore still reports success",
    async () => {
      const dir = join(root, "restore-rm-fails");
      const { vault, id, assetId, files } = await seedItem(dir);
      const entryId = (await trashFor(vault).trashItems([{ id, assetId }]))[0]!.entryId!;
      const trashRoot = join(dir, META_DIR, "trash");
      const restore = trashFor(vault, {
        hooks: {
          async after(step) {
            if (step === "restore-media-moved") await chmod(trashRoot, 0o555);
          },
        },
      });
      try {
        const [outcome] = await restore.restoreEntries([entryId]);
        expect(outcome).toMatchObject({ entryId, ok: true, id, assetId, renamed: false });
      } finally {
        await chmod(trashRoot, 0o755);
      }
      await expectFileSet(dir, files);
      expect(await vault.list()).toHaveLength(1);
    },
  );

  it("a trash failure after the media moved rolls back to a whole live item", async () => {
    const dir = join(root, "trash-fail-rollback");
    const { vault, id, assetId, files } = await seedItem(dir);
    const trash = trashFor(vault, {
      hooks: {
        after(step) {
          if (step === "media-moved") {
            throw Object.assign(new Error("locked"), { code: "EBUSY" });
          }
        },
      },
    });

    const [outcome] = await trash.trashItems([{ id, assetId }]);
    expect(outcome).toMatchObject({ id, assetId, ok: false, reason: "failed" });
    await expectFileSet(dir, files);
    expect(await trash.list()).toEqual([]);
    expect(await readdir(join(dir, META_DIR, "trash"))).toEqual([]);
  });

  it("a trash rollback failure falls back to finishing the move into Trash", async () => {
    const dir = join(root, "trash-rollback-fails");
    const { vault, id, assetId, files } = await seedItem(dir);
    const mediaPath = join(dir, "Demo.mp4");
    const trash = trashFor(vault, {
      hooks: {
        after(step) {
          if (step === "media-moved") {
            throw Object.assign(new Error("locked"), { code: "EACCES" });
          }
        },
      },
      renameFile: async (from, to) => {
        if (from.includes(`${sep}trash${sep}`) && to === mediaPath) {
          throw Object.assign(new Error("locked"), { code: "EBUSY" });
        }
        await rename(from, to);
      },
    });

    const [outcome] = await trash.trashItems([{ id, assetId }]);
    expect(outcome).toMatchObject({ id, assetId, ok: true, entryId: expect.any(String) });
    const entryId = outcome!.entryId!;
    expect(await trash.list()).toHaveLength(1);
    await originalFilesGone(dir, files);
    for (const file of files) {
      expect(
        await exists(join(dir, META_DIR, "trash", entryId, ...file.rel.split("/"))),
        file.rel,
      ).toBe(true);
    }
  });
});

describe("VaultTrash — manifest path validation and symlinks", () => {
  it("rejects a manifest naming reserved or another item's companions", async () => {
    const dir = join(root, "forged-manifest");
    await mkdir(join(dir, META_DIR), { recursive: true });
    await writeOld(join(dir, META_DIR, "tags.json"), "real tags registry");
    await writeOld(join(dir, META_DIR, "Demo 2.json"), "real other sidecar");
    const tagsEntry = "66666666-6666-4666-8666-666666666666";
    const otherEntry = "77777777-7777-4777-8777-777777777777";
    await writeRawEntry(
      dir,
      tagsEntry,
      validManifest({
        assetId: "asset-tags",
        originalId: "tags",
        originalPaths: ["tags.mp4", ".kaipu/tags.json"],
        title: "tags",
      }),
      [
        ["tags.mp4", "media"],
        [".kaipu/tags.json", "stolen tags"],
      ],
    );
    await writeRawEntry(
      dir,
      otherEntry,
      validManifest({
        originalPaths: ["Demo.mp4", ".kaipu/Demo 2.json"],
      }),
      [
        ["Demo.mp4", "media"],
        [".kaipu/Demo 2.json", "stolen sidecar"],
      ],
    );
    const trash = trashFor(new LibraryVault(dir, WS));

    expect(await trash.list()).toEqual([]);
    expect(await trash.restoreEntries([tagsEntry, otherEntry])).toEqual([
      { entryId: tagsEntry, ok: false, reason: "not-found" },
      { entryId: otherEntry, ok: false, reason: "not-found" },
    ]);
    expect(await trash.purgeExpired(T0 + 100 * TRASH_RETENTION_MS)).toEqual([]);
    expect(await trash.recover()).toEqual({ touched: [], failed: [] });
    expect(await exists(trashedAt(dir, tagsEntry))).toBe(true);
    expect(await exists(trashedAt(dir, otherEntry))).toBe(true);
    expect(await readFile(join(dir, META_DIR, "tags.json"), "utf-8")).toBe("real tags registry");
    expect(await readFile(join(dir, META_DIR, "Demo 2.json"), "utf-8")).toBe("real other sidecar");
  });

  it("rejects a restoring manifest whose restoreId is a reserved stem", async () => {
    const dir = join(root, "reserved-restore-id");
    await mkdir(join(dir, META_DIR, "trash"), { recursive: true });
    await writeFile(join(dir, META_DIR, "tags.json"), "registry");
    const entryId = "12121212-1212-4212-8212-121212121212";
    await writeRawEntry(
      dir,
      entryId,
      validManifest({
        state: "restoring",
        restoreId: "tags",
        originalPaths: ["Demo.mp4", ".kaipu/Demo.json"],
      }),
      [["Demo.mp4", "media"]],
    );
    const trash = trashFor(new LibraryVault(dir, WS));

    expect(await trash.list()).toEqual([]);
    expect(await trash.recover()).toEqual({ touched: [], failed: [] });
    expect(await trash.restoreEntries([entryId])).toEqual([
      { entryId, ok: false, reason: "not-found" },
    ]);
    expect(await trash.purgeExpired(T0 + 100 * TRASH_RETENTION_MS)).toEqual([]);
    expect(await readFile(join(dir, META_DIR, "tags.json"), "utf-8")).toBe("registry");
    expect(await exists(join(trashedAt(dir, entryId), "Demo.mp4"))).toBe(true);
  });

  it("refuses a symlinked companion source without touching its target", async () => {
    const dir = join(root, "symlink-companion");
    const outside = join(root, "outside.jpg");
    await writeFile(outside, "outside bytes");
    const { vault, id, assetId } = await seedItem(dir);
    const thumb = vault.companionPaths(id).thumbnail;
    await rm(thumb);
    await symlink(outside, thumb);

    const [outcome] = await trashFor(vault).trashItems([{ id, assetId }]);
    expect(outcome).toMatchObject({ id, assetId, ok: false, reason: "failed" });
    expect(await readFile(outside, "utf-8")).toBe("outside bytes");
    expect(await exists(join(dir, `${id}.mp4`))).toBe(true);
    expect((await lstat(thumb)).isSymbolicLink()).toBe(true);
  });

  it("refuses a symlinked .kaipu before any move or rm", async () => {
    const dir = join(root, "symlink-kaipu", "vault");
    const external = join(root, "symlink-kaipu", "outside");
    await mkdir(dir, { recursive: true });
    const entryId = "88888888-8888-4888-8888-888888888888";
    await mkdir(join(external, "trash", entryId), { recursive: true });
    await writeFile(
      join(external, "trash", entryId, "manifest.json"),
      JSON.stringify(validManifest()),
    );
    await writeFile(
      join(external, "Demo.json"),
      JSON.stringify({ sidecarVersion: 2, assetId: "asset-Demo", title: "Demo" }),
    );
    await writeFile(join(external, "tags.json"), "registry");
    await symlink(external, join(dir, META_DIR));
    await writeFile(join(dir, "Demo.mp4"), "media");

    const vault = new LibraryVault(dir, WS);
    const trash = trashFor(vault);
    expect(await trashDirectoryExists(dir)).toBe(false);
    const [outcome] = await trash.trashItems([{ id: "Demo", assetId: "asset-Demo" }]);
    expect(outcome).toMatchObject({ id: "Demo", ok: false, reason: "failed" });
    expect(await trash.list()).toEqual([]);
    expect(await trash.purgeExpired(T0 + 100 * TRASH_RETENTION_MS)).toEqual([]);
    expect(await trash.empty()).toEqual({ deleted: 0, skipped: 0 });
    expect(await trash.deleteEntry(entryId)).toEqual({ ok: false, reason: "unreadable" });
    expect(await trash.recover()).toEqual({ touched: [], failed: [] });
    expect(await exists(join(external, "trash", entryId, "manifest.json"))).toBe(true);
    expect(await readFile(join(external, "tags.json"), "utf-8")).toBe("registry");
    expect(await exists(join(dir, "Demo.mp4"))).toBe(true);
  });

  it("purge refuses a symlinked directory inside an entry before deleting any manifest path", async () => {
    const dir = join(root, "purge-symlink-path");
    const { vault, id, assetId } = await seedItem(dir);
    const trash = trashFor(vault);
    const entryId = (await trash.trashItems([{ id, assetId }]))[0]!.entryId!;
    const entryDir = trashedAt(dir, entryId);
    const external = join(root, "purge-symlink-outside");
    await mkdir(external, { recursive: true });
    await writeFile(join(external, "Demo.json"), "outside file");
    await rm(join(entryDir, META_DIR), { recursive: true });
    await symlink(external, join(entryDir, META_DIR));

    const purged = await trashFor(vault).purgeExpired(T0 + TRASH_RETENTION_MS);
    expect(purged).toEqual([]);
    expect(await readFile(join(external, "Demo.json"), "utf-8")).toBe("outside file");
    expect(await exists(join(entryDir, "Demo.mp4"))).toBe(true);
    expect(await exists(join(entryDir, "manifest.json"))).toBe(true);
  });

  it("restore refuses a symlinked companion and recovery refuses a symlinked original", async () => {
    const dir = join(root, "symlink-restore-recover");
    const outside = join(root, "outside-bytes");
    await writeFile(outside, "outside");
    const { vault, id, assetId, files } = await seedItem(dir);
    const entryId = (await trashFor(vault).trashItems([{ id, assetId }]))[0]!.entryId!;
    const entryThumb = join(dir, META_DIR, "trash", entryId, META_DIR, `${id}.jpg`);
    await rm(entryThumb);
    await symlink(outside, entryThumb);

    const [failed] = await trashFor(vault).restoreEntries([entryId]);
    expect(failed).toMatchObject({ entryId, ok: false, reason: "failed" });
    expect(await readFile(outside, "utf-8")).toBe("outside");
    expect(await trashFor(vault).list()).toEqual([expect.objectContaining({ entryId })]);

    const dir2 = join(root, "symlink-recover");
    const second = await seedItem(dir2, "Recover", "asset-Recover");
    const crashing = trashFor(second.vault, {
      hooks: {
        after(step) {
          if (step === "media-moved") throw new SimulatedCrash(step);
        },
      },
    });
    await expect(
      crashing.trashItems([{ id: "Recover", assetId: "asset-Recover" }]),
    ).rejects.toBeInstanceOf(SimulatedCrash);
    const originalThumb = second.vault.companionPaths("Recover").thumbnail;
    await rm(originalThumb);
    await symlink(outside, originalThumb);
    await trashFor(second.vault).recover();
    expect(await readFile(outside, "utf-8")).toBe("outside");
    expect((await lstat(originalThumb)).isSymbolicLink()).toBe(true);
    expect(await trashFor(second.vault).list()).toHaveLength(1);
    expect(files).toHaveLength(12);
  });
});

describe("VaultTrash — review fixes: rollback cleanup, foreign states, restore locks", () => {
  it.each(["trash", "immediate-delete"] as const)(
    "cleanup failure after a full rollback keeps every original file live (%s)",
    async (kind) => {
      const dir = join(root, `rollback-cleanup-${kind}`);
      const { vault, id, assetId, files } = await seedItem(dir);
      const trash = trashFor(vault, {
        hooks: {
          async after(step) {
            if (step !== "media-moved") return;
            const trashRoot = join(dir, META_DIR, "trash");
            const [entry] = await readdir(trashRoot);
            await writeFile(join(trashRoot, entry!, "stray.txt"), "stray");
            throw Object.assign(new Error("locked"), { code: "EACCES" });
          },
        },
      });

      const [outcome] = await trash.trashItems([{ id, assetId }], kind);
      expect(outcome).toMatchObject({ id, assetId, ok: false, reason: "failed" });
      await expectFileSet(dir, files);
      expect(await vault.list()).toHaveLength(1);
      const entries = await readdir(join(dir, META_DIR, "trash"));
      expect(entries).toHaveLength(1);
      expect(await exists(join(trashRoot(dir), entries[0]!, "manifest.json"))).toBe(true);
      expect(await exists(join(trashRoot(dir), entries[0]!, "stray.txt"))).toBe(true);
    },
  );

  function trashRoot(dir: string): string {
    return join(dir, META_DIR, "trash");
  }

  it("list and restore ignore another device's moving and restoring entries", async () => {
    const dir = join(root, "foreign-states");
    await mkdir(join(dir, META_DIR), { recursive: true });
    const movingId = "99999999-9999-4999-8999-999999999991";
    const restoringId = "99999999-9999-4999-8999-999999999992";
    const base = validManifest({
      deviceId: "other-device",
      assetId: "asset-other",
      originalId: "Other",
      originalPaths: ["Other.mp4"],
      title: "Other",
    });
    await writeRawEntry(dir, movingId, { ...base, state: "moving" }, [
      ["Other.mp4", "moving media"],
    ]);
    await writeRawEntry(
      dir,
      restoringId,
      { ...base, state: "restoring", restoreId: "OtherRestored" },
      [["Other.mp4", "restoring media"]],
    );
    const trash = trashFor(new LibraryVault(dir, WS));

    expect(await trash.list()).toEqual([]);
    expect(await trash.restoreEntries([movingId, restoringId])).toEqual([
      { entryId: movingId, ok: false, reason: "not-found" },
      { entryId: restoringId, ok: false, reason: "not-found" },
    ]);
    expect(await readFile(join(trashedAt(dir, movingId), "Other.mp4"), "utf-8")).toBe(
      "moving media",
    );
    expect(await readFile(join(trashedAt(dir, restoringId), "Other.mp4"), "utf-8")).toBe(
      "restoring media",
    );
    expect(
      JSON.parse(await readFile(join(trashedAt(dir, movingId), "manifest.json"), "utf-8")).state,
    ).toBe("moving");
  });

  it("restoring a moving entry whose original name was taken does not overwrite or move files", async () => {
    const dir = join(root, "moving-name-taken");
    const { vault, id, assetId } = await seedItem(dir);
    let moves = 0;
    const crash = trashFor(vault, {
      hooks: {
        after(step) {
          if (step !== "media-moved" && step !== "companion-moved") return;
          moves += 1;
          if (moves === 12) throw new SimulatedCrash(step);
        },
      },
    });
    await expect(crash.trashItems([{ id, assetId }])).rejects.toBeInstanceOf(SimulatedCrash);
    const entryId = (await readdir(trashRoot(dir)))[0]!;

    await writeOld(join(dir, "Demo.mp4"), "new live media");
    const trash = trashFor(vault);
    const [outcome] = await trash.restoreEntries([entryId]);
    expect(outcome).toEqual({ entryId, ok: false, reason: "failed" });
    expect(await readFile(join(dir, "Demo.mp4"), "utf-8")).toBe("new live media");
    expect(await exists(join(dir, META_DIR, "Demo.json"))).toBe(false);
    expect(await readFile(join(trashedAt(dir, entryId), "Demo.mp4"), "utf-8")).toBe(
      "media bytes of Demo",
    );
    expect(await exists(join(trashedAt(dir, entryId), META_DIR, "Demo.json"))).toBe(true);
    expect(await trash.list()).toHaveLength(1);
  });

  async function crashMoving(
    dir: string,
    id: string,
    assetId: string,
  ): Promise<{ entryId: string; files: SeededFile[] }> {
    const seeded = await seedItem(dir, id, assetId);
    const crash = trashFor(seeded.vault, {
      hooks: {
        after(step) {
          if (step === "media-moved") throw new SimulatedCrash(step);
        },
      },
    });
    await expect(crash.trashItems([{ id, assetId }])).rejects.toBeInstanceOf(SimulatedCrash);
    return { entryId: (await readdir(trashRoot(dir)))[0]!, files: seeded.files };
  }

  it("restoring a moving entry waits for the item lock on its original id", async () => {
    const dir = join(root, "restore-moving-lock");
    const { entryId, files } = await crashMoving(dir, "Demo", "asset-Demo");
    const vault = new LibraryVault(dir, WS);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let acquired!: () => void;
    const held = new Promise<void>((resolve) => {
      acquired = resolve;
    });
    const holder = withItemLock(WS, "Demo", async () => {
      acquired();
      await gate;
    });
    await held;
    let finished = false;
    const restoring = trashFor(vault)
      .restoreEntries([entryId])
      .then((outcome) => {
        finished = true;
        return outcome;
      });
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(finished).toBe(false);
    release();
    await holder;
    const [outcome] = await restoring;
    expect(outcome).toMatchObject({
      entryId,
      ok: true,
      id: "Demo",
      assetId: "asset-Demo",
      renamed: false,
    });
    await expectFileSet(dir, files);
  });

  it("restoring a restoring entry waits for the item lock on restoreId and keeps normal guards", async () => {
    const dir = join(root, "restore-restoring-lock");
    const { vault, id, assetId } = await seedItem(dir);
    const entryId = (await trashFor(vault).trashItems([{ id, assetId }]))[0]!.entryId!;
    await seedItem(dir, "Demo", "asset-other");
    const crash = trashFor(vault, {
      hooks: {
        after(step) {
          if (step === "manifest-restoring") throw new SimulatedCrash(step);
        },
      },
    });
    await expect(crash.restoreEntries([entryId])).rejects.toBeInstanceOf(SimulatedCrash);
    expect(await readManifestOnDisk(dir, entryId)).toMatchObject({
      state: "restoring",
      restoreId: "Demo (2)",
    });

    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let acquired!: () => void;
    const held = new Promise<void>((resolve) => {
      acquired = resolve;
    });
    const holder = withItemLock(WS, "Demo (2)", async () => {
      acquired();
      await gate;
    });
    await held;
    let finished = false;
    const restoring = trashFor(vault)
      .restoreEntries([entryId])
      .then((outcome) => {
        finished = true;
        return outcome;
      });
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(finished).toBe(false);
    release();
    await holder;
    const [outcome] = await restoring;
    expect(outcome).toMatchObject({
      entryId,
      ok: true,
      id: "Demo (2)",
      assetId,
      renamed: true,
    });
  });

  it("keeps restored media live when a companion target reappeared before recovery", async () => {
    const dir = join(root, "restore-committed-conflict");
    const { vault, id, assetId, files } = await seedItem(dir);
    const entryId = (await trashFor(vault).trashItems([{ id, assetId }]))[0]!.entryId!;
    const crash = trashFor(vault, {
      hooks: {
        after(step) {
          if (step === "restore-media-moved") throw new SimulatedCrash(step);
        },
      },
    });
    await expect(crash.restoreEntries([entryId])).rejects.toBeInstanceOf(SimulatedCrash);
    const media = files[0]!.rel;
    const companion = files[1]!.rel;
    // A companion left in the entry whose live path was written again meanwhile.
    const leftover = entryFiles(dir, entryId, files)[1]!;
    await mkdir(dirname(leftover), { recursive: true });
    await writeFile(leftover, "stale");

    await trashFor(vault).recover();

    expect(await exists(join(dir, media))).toBe(true);
    expect(await exists(join(dir, companion))).toBe(true);
    expect(await readFile(leftover, "utf8")).toBe("stale");
  });

  it("restoring a restoring entry still refuses already-live after settling", async () => {
    const dir = join(root, "restore-guard-live");
    const { vault, id, assetId } = await seedItem(dir);
    const entryId = (await trashFor(vault).trashItems([{ id, assetId }]))[0]!.entryId!;
    const crash = trashFor(vault, {
      hooks: {
        after(step) {
          if (step === "manifest-restoring") throw new SimulatedCrash(step);
        },
      },
    });
    await expect(crash.restoreEntries([entryId])).rejects.toBeInstanceOf(SimulatedCrash);
    const copyId = await vault.reserveIncoming("Copy", {
      sidecarVersion: 2,
      assetId,
      title: "Copy",
    });
    await writeFile(join(dir, `${copyId}.mp4`), "live copy");

    const [outcome] = await trashFor(vault).restoreEntries([entryId]);
    expect(outcome).toEqual({ entryId, ok: false, reason: "already-live" });
    expect(await trashFor(vault).list()).toHaveLength(1);
  });
});

describe("VaultTrash — restore with both copies present", () => {
  type BothMode = "hardlink" | "identical" | "differing";
  const MEDIA_BYTES = "media bytes of Demo";
  const FOREIGN_BYTES = "x".repeat(MEDIA_BYTES.length);

  async function makeBoth(target: string, source: string, mode: BothMode): Promise<void> {
    await mkdir(dirname(target), { recursive: true });
    if (mode === "hardlink") await link(source, target);
    else if (mode === "identical") await copyFile(source, target);
    else await writeFile(target, Buffer.alloc((await readFile(source)).length, 0x78));
  }

  async function seedRestoringBoth(
    dir: string,
    mode: BothMode,
  ): Promise<{
    vault: LibraryVault;
    entryId: string;
    entryMedia: string;
    target: string;
  }> {
    const seeded = await seedItem(dir);
    const vault = seeded.vault;
    const entryId = (
      await trashFor(vault).trashItems([{ id: seeded.id, assetId: seeded.assetId }])
    )[0]!.entryId!;
    const manifest = await readManifestOnDisk(dir, entryId);
    await writeFile(
      join(trashedAt(dir, entryId), "manifest.json"),
      JSON.stringify({ ...manifest, state: "restoring", restoreId: seeded.id }),
    );
    const entryMedia = join(trashedAt(dir, entryId), "Demo.mp4");
    const target = join(dir, "Demo.mp4");
    await makeBoth(target, entryMedia, mode);
    return { vault, entryId, entryMedia, target };
  }

  it.each(["hardlink", "identical", "differing"] as const)(
    "recovery settles media present in both the entry and the vault (%s)",
    async (mode) => {
      const dir = join(root, `both-recovery-${mode}`);
      const { vault, entryId, entryMedia, target } = await seedRestoringBoth(dir, mode);
      const trash = trashFor(vault);

      expect(await trash.recover()).toEqual({ touched: [entryId], failed: [] });
      const manifest = await readManifestOnDisk(dir, entryId);
      expect(manifest.state).toBe("trashed");
      expect(manifest.restoreId).toBeUndefined();
      expect(await readFile(entryMedia, "utf-8")).toBe(MEDIA_BYTES);
      if (mode === "differing") {
        expect(await readFile(target, "utf-8")).toBe(FOREIGN_BYTES);
      } else {
        expect(await exists(target)).toBe(false);
      }
      expect(await trash.list()).toHaveLength(1);
    },
  );

  it.each(["target", "entry"] as const)(
    "keeps both copies without hashing when the %s copy is evicted",
    async (which) => {
      const dir = join(root, `both-evicted-${which}`);
      const { entryId, entryMedia, target } = await seedRestoringBoth(dir, "identical");
      const evictedPath = which === "target" ? target : entryMedia;
      const synced = new LibraryVault(
        dir,
        WS,
        undefined,
        async (paths) => new Set(paths.filter((path) => path === evictedPath)),
      );
      const trash = trashFor(synced);

      expect(await trash.recover()).toEqual({ touched: [entryId], failed: [] });
      expect(await readFile(entryMedia, "utf-8")).toBe(MEDIA_BYTES);
      expect(await readFile(target, "utf-8")).toBe(MEDIA_BYTES);
      expect((await readManifestOnDisk(dir, entryId)).state).toBe("trashed");
    },
  );

  it.each(["hardlink", "identical", "differing"] as const)(
    "restore of a restoring entry with both media copies settles (%s)",
    async (mode) => {
      const dir = join(root, `both-restore-${mode}`);
      const { vault, entryId, entryMedia, target } = await seedRestoringBoth(dir, mode);
      const trash = trashFor(vault);

      const [outcome] = await trash.restoreEntries([entryId]);
      if (mode === "differing") {
        expect(outcome).toMatchObject({
          entryId,
          ok: true,
          id: "Demo (2)",
          assetId: "asset-Demo",
          renamed: true,
        });
        expect(await readFile(target, "utf-8")).toBe(FOREIGN_BYTES);
        expect(await readFile(join(dir, "Demo (2).mp4"), "utf-8")).toBe(MEDIA_BYTES);
        const restoredSidecar = JSON.parse(
          await readFile(join(dir, META_DIR, "Demo (2).json"), "utf-8"),
        ) as { assetId: string };
        expect(restoredSidecar.assetId).toBe("asset-Demo");
      } else {
        expect(outcome).toMatchObject({
          entryId,
          ok: true,
          id: "Demo",
          assetId: "asset-Demo",
          renamed: false,
        });
        expect(await readFile(target, "utf-8")).toBe(MEDIA_BYTES);
        expect(await exists(entryMedia)).toBe(false);
      }
      expect(await exists(trashedAt(dir, entryId))).toBe(false);
      expect(await trash.list()).toEqual([]);
    },
  );

  it.each(["hardlink", "identical", "differing"] as const)(
    "in-process restore rollback settles both media copies (%s)",
    async (mode) => {
      const dir = join(root, `both-rollback-${mode}`);
      const seeded = await seedItem(dir);
      const entryId = (
        await trashFor(seeded.vault).trashItems([{ id: seeded.id, assetId: seeded.assetId }])
      )[0]!.entryId!;
      const entryMedia = join(trashedAt(dir, entryId), "Demo.mp4");
      const target = join(dir, "Demo.mp4");
      const failing = trashFor(seeded.vault, {
        hooks: {
          async after(step) {
            if (step !== "restore-file-moved") return;
            await makeBoth(target, entryMedia, mode);
            throw Object.assign(new Error("locked"), { code: "EACCES" });
          },
        },
      });

      const [failed] = await failing.restoreEntries([entryId]);
      expect(failed).toEqual({ entryId, ok: false, reason: "failed" });
      const manifest = await readManifestOnDisk(dir, entryId);
      expect(manifest.state).toBe("trashed");
      expect(manifest.restoreId).toBeUndefined();
      expect(await readFile(entryMedia, "utf-8")).toBe(MEDIA_BYTES);
      if (mode === "differing") {
        expect(await readFile(target, "utf-8")).toBe(FOREIGN_BYTES);
      } else {
        expect(await exists(target)).toBe(false);
      }

      const [retried] = await trashFor(seeded.vault).restoreEntries([entryId]);
      if (mode === "differing") {
        expect(retried).toMatchObject({ entryId, ok: true, id: "Demo (2)", renamed: true });
        expect(await readFile(target, "utf-8")).toBe(FOREIGN_BYTES);
        expect(await readFile(join(dir, "Demo (2).mp4"), "utf-8")).toBe(MEDIA_BYTES);
      } else {
        expect(retried).toMatchObject({ entryId, ok: true, id: "Demo", renamed: false });
        expect(await readFile(target, "utf-8")).toBe(MEDIA_BYTES);
      }
    },
  );

  it("final entry cleanup never deletes a file that was not restored", async () => {
    const dir = join(root, "restore-stray-file");
    const { vault, id, assetId } = await seedItem(dir);
    const entryId = (await trashFor(vault).trashItems([{ id, assetId }]))[0]!.entryId!;
    const restore = trashFor(vault, {
      hooks: {
        async after(step) {
          if (step !== "restore-media-moved") return;
          await writeFile(join(trashedAt(dir, entryId), "stray.txt"), "not part of the item");
        },
      },
    });

    const [outcome] = await restore.restoreEntries([entryId]);
    expect(outcome).toMatchObject({ entryId, ok: true, id, assetId, renamed: false });
    expect(await readFile(join(trashedAt(dir, entryId), "stray.txt"), "utf-8")).toBe(
      "not part of the item",
    );
    expect(await readFile(join(dir, "Demo.mp4"), "utf-8")).toBe(MEDIA_BYTES);
  });
});

describe("VaultTrash — batch failures and recovery locks", () => {
  it("one failed item does not reject a trash batch and the rest still moves", async () => {
    const dir = join(root, "batch-trash");
    const outside = join(root, "batch-outside.jpg");
    await writeFile(outside, "outside");
    const { vault } = await seedItem(dir, "Good", "asset-Good");
    const bad = await seedItem(dir, "Bad", "asset-Bad");
    const thumb = bad.vault.companionPaths("Bad").thumbnail;
    await rm(thumb);
    await symlink(outside, thumb);

    const outcomes = await trashFor(vault).trashItems([
      { id: "Bad", assetId: "asset-Bad" },
      { id: "Good", assetId: "asset-Good" },
    ]);
    expect(outcomes[0]).toMatchObject({
      id: "Bad",
      assetId: "asset-Bad",
      ok: false,
      reason: "failed",
    });
    expect(outcomes[1]).toMatchObject({ id: "Good", assetId: "asset-Good", ok: true });
    expect(await trashFor(vault).list()).toHaveLength(1);
    expect(await exists(join(dir, "Bad.mp4"))).toBe(true);
    expect(await readFile(outside, "utf-8")).toBe("outside");
  });

  it("holds the sidecar lock across the Trash snapshot and sidecar move", async () => {
    const dir = join(root, "trash-sidecar-lock");
    const { vault, id, assetId } = await seedItem(dir);
    const sidecar = vault.sidecarPath(id);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let acquired!: () => void;
    const held = new Promise<void>((resolve) => {
      acquired = resolve;
    });
    const writer = withLock(sidecar, async () => {
      const record = JSON.parse(await readFile(sidecar, "utf-8")) as Record<string, unknown>;
      await vault.writeAtomic(
        sidecar,
        JSON.stringify({ ...record, tagIds: ["tag-late"], tagsUpdatedAt: 1 }),
      );
      acquired();
      await gate;
    });
    await held;

    let finished = false;
    const trashing = trashFor(vault)
      .trashItems([{ id, assetId }])
      .then((outcomes) => {
        finished = true;
        return outcomes;
      });
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(finished).toBe(false);
    release();
    await writer;

    const [outcome] = await trashing;
    expect(outcome).toMatchObject({ ok: true, entryId: expect.any(String) });
    expect(await exists(sidecar)).toBe(false);
    const moved = JSON.parse(
      await readFile(
        join(dir, META_DIR, "trash", outcome!.entryId!, META_DIR, `${id}.json`),
        "utf-8",
      ),
    ) as { tagIds?: string[] };
    expect(moved.tagIds).toEqual(["tag-late"]);
  });

  it("one failed restore does not reject the batch and the rest still restores", async () => {
    const dir = join(root, "batch-restore");
    const outside = join(root, "batch-restore-outside");
    await writeFile(outside, "outside");
    const good = await seedItem(dir, "GoodR", "asset-GoodR");
    const bad = await seedItem(dir, "BadR", "asset-BadR");
    const trash = trashFor(good.vault);
    const goodEntry = (await trash.trashItems([{ id: "GoodR", assetId: "asset-GoodR" }]))[0]!
      .entryId!;
    const badEntry = (await trash.trashItems([{ id: "BadR", assetId: "asset-BadR" }]))[0]!.entryId!;
    const badMedia = join(dir, META_DIR, "trash", badEntry, "BadR.mp4");
    await rm(badMedia);
    await symlink(outside, badMedia);

    const outcomes = await trash.restoreEntries([badEntry, goodEntry]);
    expect(outcomes[0]).toMatchObject({ entryId: badEntry, ok: false, reason: "failed" });
    expect(outcomes[1]).toMatchObject({
      entryId: goodEntry,
      ok: true,
      id: "GoodR",
      renamed: false,
    });
    await expectFileSet(dir, good.files, "GoodR");
    expect(await readFile(outside, "utf-8")).toBe("outside");
    expect(await trash.list()).toHaveLength(1);
    expect(bad.files).toHaveLength(12);
  });

  async function leftoverMoving(
    dir: string,
  ): Promise<{ vault: LibraryVault; id: string; assetId: string; entryId: string }> {
    const seeded = await seedItem(dir);
    const crashing = trashFor(seeded.vault, {
      hooks: {
        after(step) {
          if (step === "media-moved") throw new SimulatedCrash(step);
        },
      },
    });
    await expect(
      crashing.trashItems([{ id: seeded.id, assetId: seeded.assetId }]),
    ).rejects.toBeInstanceOf(SimulatedCrash);
    const entries = await readdir(join(dir, META_DIR, "trash"));
    return { vault: seeded.vault, id: seeded.id, assetId: seeded.assetId, entryId: entries[0]! };
  }

  it("recovery waits for the item lock before finishing a moving entry", async () => {
    const dir = join(root, "lock-item");
    const { vault, id, entryId } = await leftoverMoving(dir);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let acquired!: () => void;
    const held = new Promise<void>((resolve) => {
      acquired = resolve;
    });
    const holder = withItemLock(WS, id, async () => {
      acquired();
      await gate;
    });
    await held;
    let finished = false;
    const recovering = trashFor(vault)
      .recover()
      .then((result) => {
        finished = true;
        return result;
      });
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(finished).toBe(false);
    release();
    await holder;
    expect(await recovering).toEqual({ touched: [entryId], failed: [] });
    expect(await trashFor(vault).list()).toHaveLength(1);
  });

  it("recovery waits for the names lock before finishing a moving entry", async () => {
    const dir = join(root, "lock-names");
    const { vault, entryId } = await leftoverMoving(dir);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let acquired!: () => void;
    const held = new Promise<void>((resolve) => {
      acquired = resolve;
    });
    const holder = withLock(NAMES_LOCK, async () => {
      acquired();
      await gate;
    });
    await held;
    let finished = false;
    const recovering = trashFor(vault)
      .recover()
      .then((result) => {
        finished = true;
        return result;
      });
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(finished).toBe(false);
    release();
    await holder;
    expect(await recovering).toEqual({ touched: [entryId], failed: [] });
    expect(await trashFor(vault).list()).toHaveLength(1);
  });

  it("recovery takes the item lock of the restore target id while restoring", async () => {
    const dir = join(root, "lock-restore-id");
    const { vault, id, assetId } = await seedItem(dir);
    const entryId = (await trashFor(vault).trashItems([{ id, assetId }]))[0]!.entryId!;
    await seedItem(dir, "Demo", "asset-other");
    const crashing = trashFor(vault, {
      hooks: {
        after(step) {
          if (step === "manifest-restoring") throw new SimulatedCrash(step);
        },
      },
    });
    await expect(crashing.restoreEntries([entryId])).rejects.toBeInstanceOf(SimulatedCrash);
    expect(await readManifestOnDisk(dir, entryId)).toMatchObject({
      state: "restoring",
      restoreId: "Demo (2)",
    });

    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let acquired!: () => void;
    const held = new Promise<void>((resolve) => {
      acquired = resolve;
    });
    const holder = withItemLock(WS, "Demo (2)", async () => {
      acquired();
      await gate;
    });
    await held;
    let finished = false;
    const recovering = trashFor(vault)
      .recover()
      .then((result) => {
        finished = true;
        return result;
      });
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(finished).toBe(false);
    release();
    await holder;
    expect(await recovering).toEqual({ touched: [entryId], failed: [] });
    expect(await readManifestOnDisk(dir, entryId)).toMatchObject({ state: "trashed" });
  });
});
