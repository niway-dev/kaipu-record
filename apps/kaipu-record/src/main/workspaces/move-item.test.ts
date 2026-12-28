import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { randomBytes } from "node:crypto";
import {
  appendFile,
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, sep } from "node:path";
import { setStagingResolver, setSyncRootResolver } from "../library/atomic-write";
import { sha256FileBase64 } from "../library/content-hash";
import { DragLedger } from "../library/drag-ledger";
import { ItemMovedError, withItemLock } from "../library/item-lock";
import { LibraryVault } from "../library/library-vault";
import { VaultTagRepository } from "../library/tag-repository";
import type { Tag } from "@kaipu/domain/constants";
import {
  healMoves,
  MOVE_STEPS,
  moveItem,
  SimulatedCrash,
  type MoveJournal,
  type MoverDeps,
  type MoveSide,
  type MoveStep,
} from "./move-item";

/** Records the files created and the renames made, to see what a synced folder is shown. */
const seen = vi.hoisted(() => ({
  created: [] as string[],
  renames: [] as { from: string; to: string }[],
  /** A `.mp4` renamed into this folder is refused across volumes (EXDEV), once. */
  exdevInto: null as string | null,
  /** Runs right after a rename that went through: a provider acting once a file is in its folder. */
  afterRename: null as null | ((to: string) => Promise<void>),
}));
vi.mock("node:fs/promises", async (importActual) => {
  const actual = await importActual<typeof import("node:fs/promises")>();
  const writing = /^(w|wx|a|ax|r\+|w\+)$/;
  return {
    ...actual,
    open: async (path: string, flags?: string, ...rest: unknown[]) => {
      if (typeof flags === "string" && writing.test(flags)) seen.created.push(String(path));
      return (actual.open as (...args: unknown[]) => Promise<unknown>)(path, flags, ...rest);
    },
    copyFile: async (from: string, to: string, ...rest: unknown[]) => {
      seen.created.push(String(to));
      return (actual.copyFile as (...args: unknown[]) => Promise<void>)(from, to, ...rest);
    },
    cp: async (from: string, to: string, ...rest: unknown[]) => {
      seen.created.push(String(to));
      return (actual.cp as (...args: unknown[]) => Promise<void>)(from, to, ...rest);
    },
    rename: async (from: string, to: string) => {
      seen.renames.push({ from: String(from), to: String(to) });
      if (seen.exdevInto !== null && String(to) === join(seen.exdevInto, basename(String(to)))) {
        if (String(to).endsWith(".mp4")) {
          seen.exdevInto = null;
          throw Object.assign(new Error("cross-device link not permitted"), { code: "EXDEV" });
        }
      }
      await actual.rename(from, to);
      await seen.afterRename?.(String(to));
    },
  };
});

// chmod-based failures need an OS that enforces directory permissions (not Windows, not root).
const enforcesPermissions = process.platform !== "win32" && process.getuid?.() !== 0;

let root: string;
let src: MoveSide;
let dst: MoveSide;
let journalDir: string;

const exdev = async (): Promise<void> => {
  throw Object.assign(new Error("cross-device link not permitted"), { code: "EXDEV" });
};

function deps(extra: Partial<MoverDeps> = {}): MoverDeps {
  return { journalDir, deviceId: () => "d-test", ...extra };
}

const heal = (extra: Partial<Parameters<typeof healMoves>[0]> = {}) =>
  healMoves({ journalDir, resolve: async (side) => side.directory, ...extra });

interface Seeded {
  id: string;
  assetId: string;
  media: Buffer;
  webcam: Buffer;
}

/** The one move journal left on disk, with its file name (it fails when there is not one). */
async function journalOnDisk(): Promise<{ name: string; journal: MoveJournal }> {
  const names = await readdir(journalDir);
  expect(names).toHaveLength(1);
  const raw = await readFile(join(journalDir, names[0]!), "utf-8");
  return { name: names[0]!, journal: JSON.parse(raw) as MoveJournal };
}

/** The `quarantined` reason of the one move journal left on disk. */
async function journalReasonOnDisk(): Promise<string | undefined> {
  return (await journalOnDisk()).journal.quarantined;
}

/** Another file at `path`, made beside it and renamed over it: a new inode, as a provider does. */
async function replaceWith(path: string, bytes: Buffer, mtime?: Date): Promise<void> {
  await writeFile(`${path}.theirs`, bytes);
  if (mtime) await utimes(`${path}.theirs`, mtime, mtime);
  await rename(`${path}.theirs`, path);
}

/** A recording with every file an item owns today, and two tags. */
async function seedItem(dir: string, id = "Demo", options: { tags?: string[] } = {}) {
  const vault = new LibraryVault(dir);
  const repo = new VaultTagRepository(
    () => vault,
    () => "d-src",
  );
  const tags: Tag[] = [];
  for (const name of options.tags ?? ["Client X", "Draft"])
    tags.push(await repo.create(name, "amber"));
  const media = randomBytes(64 * 1024);
  const webcam = randomBytes(16 * 1024);
  await writeFile(join(dir, `${id}.mp4`), media);
  // Delivered a while ago: a fresh file reads as still copying in a synced vault.
  const past = new Date(Date.now() - 120_000);
  await utimes(join(dir, `${id}.mp4`), past, past);
  const info = await stat(join(dir, `${id}.mp4`));
  const assetId = `asset-${id}`;
  const meta = join(dir, ".kaipu");
  await mkdir(join(meta, `${id}.assets`), { recursive: true });
  await writeFile(
    join(meta, `${id}.json`),
    JSON.stringify({
      sidecarVersion: 2,
      assetId,
      title: "Demo take",
      createdAt: 1_700_000_000_000,
      derivedFromAssetId: null,
      tagIds: tags.map((t) => t.id),
      tagNames: tags.map((t) => t.name),
    }),
  );
  await writeFile(join(meta, `${id}.jpg`), "thumb");
  await writeFile(join(meta, `${id}.cursor.json`), "[]");
  await writeFile(join(meta, `${id}.edit.json`), '{"scene":1}');
  await writeFile(
    join(meta, `${id}.edit.meta.json`),
    JSON.stringify({
      sourceSizeBytes: info.size,
      sourceMtimeMs: info.mtimeMs,
      assetIds: ["slide"],
      savedAt: 1,
      exportedSavedAt: null,
    }),
  );
  await writeFile(join(meta, `${id}.canvas.json`), '{"items":[]}');
  await writeFile(join(meta, `${id}.text.json`), '{"schemaVersion":1,"assets":{}}');
  await writeFile(join(meta, `${id}.transcript.json`), '{"schemaVersion":1,"segments":[]}');
  await writeFile(join(meta, `${id}.assets`, "slide.png"), "png");
  await writeFile(join(meta, `${id}.webcam.mp4`), webcam);
  return { id, assetId, media, webcam } satisfies Seeded;
}

async function filesOf(dir: string, id: string): Promise<string[]> {
  const all = [
    ...(await readdir(dir)).filter((n) => n.startsWith(id)),
    ...(await readdir(join(dir, ".kaipu")).catch(() => [])).filter((n) => n.startsWith(id)),
  ];
  return all.sort();
}

/** Every listed copy of `assetId` across both workspaces. */
async function copiesOf(assetId: string): Promise<{ dir: string; id: string }[]> {
  const out: { dir: string; id: string }[] = [];
  for (const side of [src, dst]) {
    for (const item of await new LibraryVault(side.directory).list()) {
      if (item.assetId === assetId) out.push({ dir: side.directory, id: item.id });
    }
  }
  return out;
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "kaipu-move-"));
  src = { workspaceId: "ws-src", directory: join(root, "src") };
  dst = { workspaceId: "ws-dst", directory: join(root, "dst") };
  journalDir = join(root, "userData", "workspace-moves");
  seen.created.length = 0;
  seen.renames.length = 0;
  seen.afterRename = null;
  await mkdir(src.directory);
  await mkdir(dst.directory);
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("moveItem — same volume", () => {
  it("links the media and moves every file of the item, keeping its identity", async () => {
    const item = await seedItem(src.directory);
    const outcome = await moveItem({ source: src, target: dst, id: item.id }, deps());
    expect(outcome).toEqual({ ok: true, id: "Demo", newId: "Demo", mode: "linked" });

    expect(await filesOf(src.directory, "Demo")).toEqual([]);
    expect(await filesOf(dst.directory, "Demo")).toEqual([
      "Demo.assets",
      "Demo.canvas.json",
      "Demo.cursor.json",
      "Demo.edit.json",
      "Demo.edit.meta.json",
      "Demo.jpg",
      "Demo.json",
      "Demo.mp4",
      "Demo.text.json",
      "Demo.transcript.json",
      "Demo.webcam.mp4",
    ]);
    const moved = await new LibraryVault(dst.directory).describe("Demo");
    expect(moved?.assetId).toBe(item.assetId);
    expect(moved?.title).toBe("Demo take");
    expect(await readFile(join(dst.directory, "Demo.mp4"))).toEqual(item.media);
    expect(await readdir(journalDir)).toEqual([]);
  });

  it("stamps the linked file after the source name is gone, so the next transcript open does not re-hash", async () => {
    const item = await seedItem(src.directory);
    // The source has a cached hash, so the move can stamp the target without hashing.
    await new LibraryVault(src.directory).ensureContentHash(item.id);
    const outcome = await moveItem({ source: src, target: dst, id: item.id }, deps());
    expect(outcome).toMatchObject({ ok: true, mode: "linked" });
    // Unlinking the source name changes the shared inode's ctime; the stamp must match that.
    expect(await new LibraryVault(dst.directory).cachedContentHash("Demo")).toMatchObject({
      status: "hit",
    });
  });

  it("gives a colliding stem a suffix and never overwrites the item already there", async () => {
    const item = await seedItem(src.directory);
    await writeFile(join(dst.directory, "Demo.mp4"), "someone else");
    const outcome = await moveItem({ source: src, target: dst, id: item.id }, deps());
    expect(outcome).toMatchObject({ ok: true, newId: "Demo (2)" });
    expect(await readFile(join(dst.directory, "Demo.mp4"), "utf-8")).toBe("someone else");
    expect(await readFile(join(dst.directory, "Demo (2).mp4"))).toEqual(item.media);
    expect(await readFile(join(dst.directory, ".kaipu", "Demo (2).edit.json"), "utf-8")).toBe(
      '{"scene":1}',
    );
    expect((await new LibraryVault(dst.directory).describe("Demo (2)"))?.assetId).toBe(
      item.assetId,
    );
  });

  it("refuses when the target already holds the same item (a copied folder)", async () => {
    const item = await seedItem(src.directory);
    await seedItem(dst.directory, "Elsewhere");
    await writeFile(
      join(dst.directory, ".kaipu", "Elsewhere.json"),
      JSON.stringify({ sidecarVersion: 2, assetId: item.assetId }),
    );
    const outcome = await moveItem({ source: src, target: dst, id: item.id }, deps());
    expect(outcome).toEqual({ ok: false, id: "Demo", reason: "already-there" });
    expect(await filesOf(src.directory, "Demo")).toHaveLength(11);
  });

  it("refuses an id that holds another item now", async () => {
    await seedItem(src.directory);
    const outcome = await moveItem(
      { source: src, target: dst, id: "Demo", expectedAssetId: "someone-else" },
      deps(),
    );
    expect(outcome).toMatchObject({ ok: false, reason: "not-found" });
  });
});

describe("moveItem — across volumes (EXDEV)", () => {
  it("copies, verifies the sha256, places, then deletes the source; caches stay fresh", async () => {
    const item = await seedItem(src.directory);
    const outcome = await moveItem(
      { source: src, target: dst, id: item.id },
      deps({ fs: { link: exdev } }),
    );
    expect(outcome).toMatchObject({ ok: true, newId: "Demo", mode: "copied" });
    expect(await filesOf(src.directory, "Demo")).toEqual([]);
    expect(await readFile(join(dst.directory, "Demo.mp4"))).toEqual(item.media);
    expect(await readFile(join(dst.directory, ".kaipu", "Demo.webcam.mp4"))).toEqual(item.webcam);
    expect(await readFile(join(dst.directory, ".kaipu", "Demo.canvas.json"), "utf-8")).toBe(
      '{"items":[]}',
    );
    expect(await readFile(join(dst.directory, ".kaipu", "Demo.text.json"), "utf-8")).toBe(
      '{"schemaVersion":1,"assets":{}}',
    );
    expect(await readFile(join(dst.directory, ".kaipu", "Demo.transcript.json"), "utf-8")).toBe(
      '{"schemaVersion":1,"segments":[]}',
    );

    // The hash cache matches the new file, and the edit project is still fresh (decision 8).
    const moved = await new LibraryVault(dst.directory).describe("Demo");
    expect(moved?.contentSha256).toBe(await sha256FileBase64(join(dst.directory, "Demo.mp4")));
    const now = await stat(join(dst.directory, "Demo.mp4"));
    const meta = JSON.parse(
      await readFile(join(dst.directory, ".kaipu", "Demo.edit.meta.json"), "utf-8"),
    );
    expect(meta).toMatchObject({ sourceSizeBytes: now.size, sourceMtimeMs: now.mtimeMs });
    // No staging left behind.
    expect(await readdir(join(dst.directory, ".kaipu", "tmp")).catch(() => [])).toEqual([]);
  });

  it.each([
    ["older than the image (a flat editor overwrote it)", -60],
    ["newer than the image (a normal canvas save)", 1],
  ])(
    "keeps how old the canvas document is next to its image across a copy: %s",
    async (_name, offsetSeconds) => {
      const item = await seedItem(src.directory);
      const base = 1_700_000_000;
      await utimes(join(src.directory, "Demo.mp4"), base, base);
      await utimes(
        join(src.directory, ".kaipu", "Demo.canvas.json"),
        base + offsetSeconds,
        base + offsetSeconds,
      );
      // The copy of the image gets the copy time; the document keeps its gap to it (features/image-editor-canvas).
      await moveItem({ source: src, target: dst, id: item.id }, deps({ fs: { link: exdev } }));
      const media = await stat(join(dst.directory, "Demo.mp4"));
      const doc = await stat(join(dst.directory, ".kaipu", "Demo.canvas.json"));
      expect(Math.round((doc.mtimeMs - media.mtimeMs) / 1000)).toBe(offsetSeconds);
    },
  );

  it("a copy that keeps its mtime still gets the stamp of the new file, so it is not re-hashed", async () => {
    const item = await seedItem(src.directory);
    // A whole second, so restoring it through utimes reads back exactly.
    const kept = 1_700_000_000;
    await utimes(join(src.directory, "Demo.mp4"), kept, kept);
    const outcome = await moveItem(
      { source: src, target: dst, id: item.id },
      deps({
        fs: { link: exdev },
        hooks: {
          // The copy is made with a new mtime; put the source's back, as a tool that keeps it would.
          after: async (step) => {
            if (step !== "media-verified") return;
            const staged = join(dst.directory, ".kaipu", "tmp");
            for (const dir of await readdir(staged)) {
              await utimes(join(staged, dir, "Demo.mp4"), kept, kept);
            }
          },
        },
      }),
    );
    expect(outcome).toMatchObject({ ok: true, mode: "copied" });
    const now = await stat(join(dst.directory, "Demo.mp4"));
    // The mtime is the one the source had, so the early return for "unchanged" is taken, and the
    // stamp was still rewritten for the new file (its own ctime and inode).
    expect(now.mtimeMs).toBe(kept * 1000);
    const vault = new LibraryVault(dst.directory);
    const sidecar = await vault.sidecar("Demo");
    expect(sidecar).toMatchObject({
      hashedSizeBytes: now.size,
      hashedMtimeMs: now.mtimeMs,
      hashedCtimeMs: now.ctimeMs,
      hashedIno: now.ino,
    });
    expect(await vault.cachedContentHash("Demo")).toMatchObject({ status: "hit" });
  });

  it("aborts on a checksum mismatch and leaves the source untouched", async () => {
    const item = await seedItem(src.directory);
    const before = await filesOf(src.directory, "Demo");
    const outcome = await moveItem(
      { source: src, target: dst, id: item.id },
      deps({
        fs: {
          link: exdev,
          sha256: async (path) =>
            path.includes(join(".kaipu", "tmp")) ? "corrupt" : sha256FileBase64(path),
        },
      }),
    );
    expect(outcome).toEqual({ ok: false, id: "Demo", reason: "checksum-mismatch" });
    expect(await filesOf(src.directory, "Demo")).toEqual(before);
    expect(await readFile(join(src.directory, "Demo.mp4"))).toEqual(item.media);
    expect(await filesOf(dst.directory, "Demo")).toEqual([]);
    expect(await readdir(journalDir)).toEqual([]);
  });

  it("refuses when the target drive has no room", async () => {
    const item = await seedItem(src.directory);
    const outcome = await moveItem(
      { source: src, target: dst, id: item.id },
      deps({ fs: { link: exdev, freeBytes: async () => 1024 } }),
    );
    expect(outcome).toMatchObject({ ok: false, reason: "no-room" });
    expect(await filesOf(dst.directory, "Demo")).toEqual([]);
  });
});

describe("moveItem — a synced side (decision 15; NIW2-577): copy, verify at the final path, delete", () => {
  const noLink = (calls: string[]) => async (_from: string, to: string) => {
    calls.push(to);
    throw new Error("a synced workspace must never be hard-linked");
  };

  for (const synced of ["source", "target", "both"] as const) {
    it(`never hard-links when the ${synced} is synced, though both are on one device`, async () => {
      const item = await seedItem(src.directory);
      const source: MoveSide =
        synced !== "target" ? { ...src, scratch: join(root, "scratch", "src") } : src;
      const target: MoveSide =
        synced !== "source" ? { ...dst, scratch: join(root, "scratch", "dst") } : dst;
      const links: string[] = [];
      const hashed: string[] = [];
      const outcome = await moveItem(
        { source, target, id: item.id },
        deps({
          fs: {
            link: noLink(links),
            sha256: async (path) => {
              hashed.push(path);
              return sha256FileBase64(path);
            },
          },
        }),
      );
      expect(outcome).toMatchObject({ ok: true, newId: "Demo", mode: "copied" });
      expect(links).toEqual([]);
      // Verified where it now lives, not only in staging.
      expect(hashed).toContain(join(dst.directory, "Demo.mp4"));
      expect((await stat(join(dst.directory, "Demo.mp4"))).nlink).toBe(1);
      expect((await stat(join(dst.directory, ".kaipu", "Demo.webcam.mp4"))).nlink).toBe(1);
      expect(await readFile(join(dst.directory, "Demo.mp4"))).toEqual(item.media);
      expect(await filesOf(src.directory, "Demo")).toEqual([]);
      expect(await readdir(journalDir)).toEqual([]);
    });
  }

  it("refuses an evicted source before reading a byte of it (the renderer's list may be old)", async () => {
    const item = await seedItem(src.directory);
    const source: MoveSide = { ...src, scratch: join(root, "scratch", "src") };
    const read: string[] = [];
    const before = await filesOf(src.directory, "Demo");
    const outcome = await moveItem(
      { source, target: dst, id: item.id },
      deps({
        fs: {
          evicted: async (paths) => new Set(paths.filter((p) => p.endsWith("Demo.mp4"))),
          sha256: async (path) => {
            read.push(path);
            return sha256FileBase64(path);
          },
        },
      }),
    );
    expect(outcome).toEqual({ ok: false, id: "Demo", reason: "evicted" });
    expect(read).toEqual([]);
    expect(await filesOf(dst.directory, "Demo")).toEqual([]);
    expect(await filesOf(src.directory, "Demo")).toEqual(before);
  });

  it("refuses an item the provider is still delivering, and leaves the source alone", async () => {
    const item = await seedItem(src.directory);
    const source: MoveSide = { ...src, scratch: join(root, "scratch", "src") };
    const before = await filesOf(src.directory, "Demo");
    // The file was just delivered: a synced vault reports it as still copying.
    const now = new Date();
    await utimes(join(src.directory, "Demo.mp4"), now, now);
    const outcome = await moveItem(
      { source, target: dst, id: item.id },
      deps({ fs: { evicted: async () => new Set() } }),
    );
    expect(outcome).toEqual({ ok: false, id: "Demo", reason: "still-copying" });
    expect(await filesOf(dst.directory, "Demo")).toEqual([]);
    expect(await filesOf(src.directory, "Demo")).toEqual(before);
  });

  it("refuses when only a companion or an asset is evicted, before anything is written", async () => {
    for (const [index, suffix] of [
      ".jpg",
      ".transcript.json",
      `.assets${sep}slide.png`,
    ].entries()) {
      const item = await seedItem(src.directory, `Clip${index}`, {
        tags: index === 0 ? undefined : [],
      });
      await writeFile(join(src.directory, ".kaipu", `${item.id}.transcript.json`), "{}");
      await writeFile(join(src.directory, ".kaipu", `${item.id}.assets`, "slide.png"), "png");
      const source: MoveSide = { ...src, scratch: join(root, "scratch", "src") };
      const read: string[] = [];
      const outcome = await moveItem(
        { source, target: dst, id: item.id },
        deps({
          fs: {
            evicted: async (paths) =>
              new Set(paths.filter((p) => p.endsWith(`${item.id}${suffix}`))),
            sha256: async (path) => {
              read.push(path);
              return sha256FileBase64(path);
            },
          },
        }),
      );
      expect(outcome).toEqual({ ok: false, id: item.id, reason: "evicted" });
      expect(read).toEqual([]);
      expect(await readdir(journalDir).catch(() => [])).toEqual([]); // no journal was written
      expect(await filesOf(dst.directory, item.id)).toEqual([]);
    }
  });

  it("refuses when a file in a sub-folder of the assets folder is evicted (the copy recurses)", async () => {
    const item = await seedItem(src.directory);
    const nested = join(src.directory, ".kaipu", `${item.id}.assets`, "deep", "er");
    await mkdir(nested, { recursive: true });
    await writeFile(join(nested, "slide.png"), "png");
    const source: MoveSide = { ...src, scratch: join(root, "scratch", "src") };
    const read: string[] = [];
    const outcome = await moveItem(
      { source, target: dst, id: item.id },
      deps({
        fs: {
          evicted: async (paths) => new Set(paths.filter((p) => p.endsWith("slide.png"))),
          sha256: async (path) => {
            read.push(path);
            return sha256FileBase64(path);
          },
        },
      }),
    );
    expect(outcome).toEqual({ ok: false, id: item.id, reason: "evicted" });
    expect(read).toEqual([]);
    expect(await filesOf(dst.directory, item.id)).toEqual([]);
  });

  it("refuses as io, not evicted, when the assets folder cannot be listed", async () => {
    const item = await seedItem(src.directory);
    // A file where the folder should be: readdir fails with ENOTDIR, not ENOENT.
    await rm(join(src.directory, ".kaipu", `${item.id}.assets`), { recursive: true, force: true });
    await writeFile(join(src.directory, ".kaipu", `${item.id}.assets`), "not a folder");
    const source: MoveSide = { ...src, scratch: join(root, "scratch", "src") };
    const read: string[] = [];
    const outcome = await moveItem(
      { source, target: dst, id: item.id },
      deps({
        fs: {
          evicted: async () => new Set(),
          sha256: async (path) => {
            read.push(path);
            return sha256FileBase64(path);
          },
        },
      }),
    );
    expect(outcome).toEqual({ ok: false, id: item.id, reason: "io" });
    expect(read).toEqual([]);
    expect(await filesOf(dst.directory, item.id)).toEqual([]);
  });

  it("stages a synced target's copy in its scratch folder, never inside the synced folder", async () => {
    const item = await seedItem(src.directory);
    const target: MoveSide = { ...dst, scratch: join(root, "scratch", "dst") };
    const stagedIn: string[] = [];
    // Observed inside the hook, asserted outside it: `moveItem` turns an error thrown in a hook
    // into a refusal, so an `expect` there could never fail this test.
    let inFolderDuringCopy: string[] | null = null;
    const outcome = await moveItem(
      { source: src, target, id: item.id },
      deps({
        hooks: {
          after: async (step) => {
            if (step === "media-copied") {
              stagedIn.push(...(await readdir(join(root, "scratch", "dst", "tmp"))));
              inFolderDuringCopy = await readdir(join(dst.directory, ".kaipu", "tmp")).catch(
                () => [],
              );
            }
          },
        },
      }),
    );
    expect(outcome).toMatchObject({ ok: true, id: item.id });
    expect(stagedIn).toHaveLength(1);
    expect(inFolderDuringCopy).toEqual([]);
    expect(await readdir(join(dst.directory, ".kaipu", "tmp")).catch(() => [])).toEqual([]);
  });

  it("a synced target's media refused across volumes is copied outside the folder, never into it (round 11 #13)", async () => {
    const item = await seedItem(src.directory);
    const target: MoveSide = { ...dst, scratch: join(root, "scratch", "dst") };
    // The folder is found synced through its provider root, which the app's detection knows.
    setSyncRootResolver(() => dst.directory);
    seen.exdevInto = dst.directory;
    try {
      const outcome = await moveItem({ source: src, target, id: item.id }, deps());
      expect(outcome).toMatchObject({ ok: true, id: item.id });
      expect(await readFile(join(dst.directory, "Demo.mp4"))).toEqual(item.media);
      // Never written under a name the provider sees: the media arrived by rename, whole.
      expect(seen.created).not.toContain(join(dst.directory, "Demo.mp4"));
      // The refusal really happened (the hook clears itself when it throws), so the media took
      // the cross-volume path: a staged copy outside the folder, then one rename into it.
      expect(seen.exdevInto).toBeNull();
      const staged = seen.created.filter((path) => path.endsWith(".part"));
      expect(staged).not.toEqual([]);
      expect(staged.some((path) => path.startsWith(dst.directory))).toBe(false);
    } finally {
      setSyncRootResolver(() => null);
      seen.exdevInto = null;
    }
  });

  it("a source that changed after it was copied is kept, and the move is left for review", async () => {
    const item = await seedItem(src.directory);
    const target: MoveSide = { ...dst, scratch: join(root, "scratch", "dst") };
    const outcome = await moveItem(
      { source: src, target, id: item.id },
      deps({
        hooks: {
          // A provider brings a newer version of the source in after the copy was verified.
          after: async (step) => {
            if (step === "committed") await appendFile(join(src.directory, "Demo.mp4"), "newer");
          },
        },
      }),
    );
    // The item is in the target, and the outcome says the original stayed: never a plain "moved".
    expect(outcome).toMatchObject({ ok: true, id: "Demo", keptOriginal: "source-changed" });
    expect((await stat(join(src.directory, "Demo.mp4"))).size).toBe(item.media.length + 5);
    expect(
      await readFile(join(target.directory, `${(outcome as { newId: string }).newId}.mp4`)),
    ).toEqual(item.media);
    const journals = await readdir(journalDir);
    expect(journals).toHaveLength(1);
    expect(JSON.parse(await readFile(join(journalDir, journals[0]!), "utf-8"))).toMatchObject({
      quarantined: "source media changed after the move committed",
    });
  });

  it("a source edit project saved after the copy is kept with its media, and the move is left for review", async () => {
    const item = await seedItem(src.directory);
    const target: MoveSide = { ...dst, scratch: join(root, "scratch", "dst") };
    const outcome = await moveItem(
      { source: src, target, id: item.id },
      deps({
        hooks: {
          // Another Mac saves the edit project into the synced source folder during the copy.
          after: async (step) => {
            if (step === "committed") {
              await writeFile(join(src.directory, ".kaipu", "Demo.edit.json"), '{"scene":2}');
            }
          },
        },
      }),
    );
    expect(outcome).toMatchObject({ ok: true, id: "Demo", keptOriginal: "source-changed" });
    expect(await readFile(join(src.directory, "Demo.mp4"))).toEqual(item.media);
    expect(await readFile(join(src.directory, ".kaipu", "Demo.edit.json"), "utf-8")).toBe(
      '{"scene":2}',
    );
    const journals = await readdir(journalDir);
    expect(JSON.parse(await readFile(join(journalDir, journals[0]!), "utf-8"))).toMatchObject({
      quarantined: "source edit project changed after the move committed",
    });
  });

  it("a source record that now belongs to another item is not deleted with the media", async () => {
    const item = await seedItem(src.directory);
    const target: MoveSide = { ...dst, scratch: join(root, "scratch", "dst") };
    const outcome = await moveItem(
      { source: src, target, id: item.id },
      deps({
        hooks: {
          after: async (step) => {
            if (step === "committed") {
              const path = join(src.directory, ".kaipu", "Demo.json");
              const record = JSON.parse(await readFile(path, "utf-8"));
              await writeFile(path, JSON.stringify({ ...record, assetId: "someone-else" }));
            }
          },
        },
      }),
    );
    expect(outcome).toMatchObject({ ok: true, keptOriginal: "source-changed" });
    expect(await readFile(join(src.directory, "Demo.mp4"))).toEqual(item.media);
    // Kept because of the RECORD, not another check, and the other item's record is untouched.
    expect(await journalReasonOnDisk()).toBe("source record changed after the move committed");
    const record = JSON.parse(await readFile(join(src.directory, ".kaipu", "Demo.json"), "utf-8"));
    expect(record.assetId).toBe("someone-else");
  });

  it("a source whose only difference is its mtime, with the same bytes, is removed as normal", async () => {
    const item = await seedItem(src.directory);
    const target: MoveSide = { ...dst, scratch: join(root, "scratch", "dst") };
    const outcome = await moveItem(
      { source: src, target, id: item.id },
      deps({
        hooks: {
          // A provider touches the file's mtime after the copy was verified; the bytes are the same.
          after: async (step) => {
            if (step === "committed") {
              const later = new Date(Date.now() + 60_000);
              await utimes(join(src.directory, "Demo.mp4"), later, later);
            }
          },
        },
      }),
    );
    expect(outcome.ok).toBe(true);
    expect(outcome).not.toHaveProperty("keptOriginal");
    expect(await filesOf(src.directory, "Demo")).toEqual([]);
    expect(await readdir(journalDir).catch(() => [])).toEqual([]);
  });

  it("a source whose mtime changed and whose bytes differ is kept", async () => {
    const item = await seedItem(src.directory);
    const target: MoveSide = { ...dst, scratch: join(root, "scratch", "dst") };
    const outcome = await moveItem(
      { source: src, target, id: item.id },
      deps({
        hooks: {
          after: async (step) => {
            if (step === "committed") {
              // Same size, different bytes, newer mtime.
              const path = join(src.directory, "Demo.mp4");
              await writeFile(path, randomBytes(item.media.length));
              const later = new Date(Date.now() + 60_000);
              await utimes(path, later, later);
            }
          },
        },
      }),
    );
    expect(outcome).toMatchObject({ ok: true, keptOriginal: "source-changed" });
    expect((await stat(join(src.directory, "Demo.mp4"))).size).toBe(item.media.length);
  });

  it("an evicted source that looks changed is kept without reading it", async () => {
    const item = await seedItem(src.directory);
    const target: MoveSide = { ...dst, scratch: join(root, "scratch", "dst") };
    const source: MoveSide = { ...src, scratch: join(root, "scratch", "src") };
    let committed = false;
    const hashed: string[] = [];
    const outcome = await moveItem(
      { source, target, id: item.id },
      deps({
        fs: {
          evicted: async (paths) =>
            new Set(committed ? paths.filter((p) => p.endsWith("Demo.mp4")) : []),
          sha256: async (path) => {
            if (committed) hashed.push(path);
            return sha256FileBase64(path);
          },
        },
        hooks: {
          after: async (step) => {
            if (step === "committed") {
              committed = true;
              const later = new Date(Date.now() + 60_000);
              await utimes(join(src.directory, "Demo.mp4"), later, later);
            }
          },
        },
      }),
    );
    expect(outcome).toMatchObject({ ok: true, keptOriginal: "source-changed" });
    expect(hashed).toEqual([]); // nothing was hashed after the commit: reading it would download it
    expect(await readFile(join(src.directory, "Demo.mp4"))).toEqual(item.media);
  });

  it("refuses with no-room when the staging volume of a synced target is full, not the target's", async () => {
    const item = await seedItem(src.directory);
    const scratch = join(root, "scratch", "dst");
    const target: MoveSide = { ...dst, scratch };
    const outcome = await moveItem(
      { source: src, target, id: item.id },
      deps({
        fs: { freeBytes: async (directory) => (directory === scratch ? 1024 : 1e12) },
      }),
    );
    expect(outcome).toMatchObject({ ok: false, reason: "no-room" });
    expect(await filesOf(dst.directory, "Demo")).toEqual([]);
    expect(await readFile(join(src.directory, "Demo.mp4"))).toEqual(item.media);
  });

  it("a failing re-hash at the final path leaves no stray media in the target", async () => {
    const item = await seedItem(src.directory);
    const target: MoveSide = { ...dst, scratch: join(root, "scratch", "dst") };
    const outcome = await moveItem(
      { source: src, target, id: item.id },
      deps({
        fs: {
          sha256: async (path) => {
            if (path === join(dst.directory, "Demo.mp4")) {
              throw Object.assign(new Error("read failed"), { code: "EIO" });
            }
            return sha256FileBase64(path);
          },
        },
      }),
    );
    expect(outcome).toMatchObject({ ok: false, reason: "io" });
    expect(await filesOf(dst.directory, "Demo")).toEqual([]);
    expect(await readFile(join(src.directory, "Demo.mp4"))).toEqual(item.media);
    expect(await readdir(journalDir)).toEqual([]);
  });

  it("a mismatch at the final path rolls the target back and leaves the source intact", async () => {
    const item = await seedItem(src.directory);
    const before = await filesOf(src.directory, "Demo");
    const target: MoveSide = { ...dst, scratch: join(root, "scratch", "dst") };
    const outcome = await moveItem(
      { source: src, target, id: item.id },
      deps({
        fs: {
          sha256: async (path) =>
            path === join(dst.directory, "Demo.mp4") ? "corrupt" : sha256FileBase64(path),
        },
      }),
    );
    expect(outcome).toEqual({ ok: false, id: "Demo", reason: "checksum-mismatch" });
    expect(await filesOf(src.directory, "Demo")).toEqual(before);
    expect(await filesOf(dst.directory, "Demo")).toEqual([]);
    expect(await readdir(journalDir)).toEqual([]);
  });

  it("a rollback leaves a file that is not the one the move placed (a foreign file at the final name)", async () => {
    const item = await seedItem(src.directory);
    const target: MoveSide = { ...dst, scratch: join(root, "scratch", "dst") };
    const finalPath = join(dst.directory, "Demo.mp4");
    let calls = 0;
    const outcome = await moveItem(
      { source: src, target, id: item.id },
      deps({
        fs: {
          sha256: async (path) => {
            if (path !== finalPath) return sha256FileBase64(path);
            // The placed file is replaced by another one (a provider rewrote it, or someone put
            // one there) before the check that fails; the rollback must not remove that file.
            // The new file is made beside the old one and renamed over it: it gets its own inode
            // while the old one still exists, whatever the file system does with freed inodes.
            calls += 1;
            const placed = (await stat(finalPath, { bigint: true })).ino;
            await writeFile(`${finalPath}.theirs`, "someone else's file");
            await rename(`${finalPath}.theirs`, finalPath);
            expect((await stat(finalPath, { bigint: true })).ino).not.toBe(placed);
            return "corrupt";
          },
        },
      }),
    );
    expect(outcome).toEqual({ ok: false, id: "Demo", reason: "checksum-mismatch" });
    // The re-verify, then the rollback's own content check of the name it did not recognize.
    expect(calls).toBe(2);
    expect(await readFile(finalPath, "utf-8")).toBe("someone else's file");
    expect(await readFile(join(src.directory, "Demo.mp4"))).toEqual(item.media);
  });

  it("a rollback removes the placed media a provider re-inoded, when its bytes are the ones that were copied", async () => {
    const item = await seedItem(src.directory);
    const target: MoveSide = { ...dst, scratch: join(root, "scratch", "dst") };
    const finalPath = join(dst.directory, "Demo.mp4");
    let calls = 0;
    const outcome = await moveItem(
      { source: src, target, id: item.id },
      deps({
        fs: {
          sha256: async (path) => {
            if (path !== finalPath) return sha256FileBase64(path);
            calls += 1;
            if (calls === 1) {
              // The provider gives the placed file a new inode right after the rename, with the
              // same bytes: the re-verify sees two different files and the move rolls back.
              await writeFile(`${finalPath}.again`, item.media);
              await rename(`${finalPath}.again`, finalPath);
            }
            return sha256FileBase64(path);
          },
        },
      }),
    );
    expect(outcome).toEqual({ ok: false, id: "Demo", reason: "checksum-mismatch" });
    // No stray media is left under the final name for the target to adopt as a new item.
    expect(await filesOf(dst.directory, "Demo")).toEqual([]);
    expect(await readFile(join(src.directory, "Demo.mp4"))).toEqual(item.media);
  });

  it("healing asks once per workspace, however many entries share it", async () => {
    const crash = deps({
      hooks: {
        after: (at) => {
          if (at === "media-placed") throw new SimulatedCrash(at);
        },
      },
    });
    for (const id of ["Demo", "Other"]) {
      await seedItem(src.directory, id, { tags: [] });
      await expect(moveItem({ source: src, target: dst, id }, crash)).rejects.toBeInstanceOf(
        SimulatedCrash,
      );
    }
    // The target's provider does not answer: each answer would cost the availability bound.
    const asked: string[] = [];
    const report = await heal({
      resolve: async (side) => {
        asked.push(side.workspaceId);
        return side.workspaceId === dst.workspaceId ? null : side.directory;
      },
    });
    expect(report).toMatchObject({ healed: 0, waiting: 2 });
    expect(asked.filter((w) => w === dst.workspaceId)).toHaveLength(1);
  });

  it("healing does not ask for the target while the source is not connected", async () => {
    const item = await seedItem(src.directory);
    await expect(
      moveItem(
        { source: src, target: dst, id: item.id },
        deps({
          hooks: {
            after: (at) => {
              if (at === "media-placed") throw new SimulatedCrash(at);
            },
          },
        }),
      ),
    ).rejects.toBeInstanceOf(SimulatedCrash);
    const asked: string[] = [];
    await heal({
      resolve: async (side) => {
        asked.push(side.workspaceId);
        return side.workspaceId === src.workspaceId ? null : side.directory;
      },
    });
    expect(asked).toEqual([src.workspaceId]);
  });

  it("healing waits, without reading, while the target copy is offloaded on a synced side", async () => {
    const item = await seedItem(src.directory);
    const target: MoveSide = { ...dst, scratch: join(root, "scratch", "dst") };
    await expect(
      moveItem(
        { source: src, target, id: item.id },
        deps({
          hooks: {
            after: (at) => {
              if (at === "media-placed") throw new SimulatedCrash(at);
            },
          },
        }),
      ),
    ).rejects.toBeInstanceOf(SimulatedCrash);

    // The copy has a new mtime, so a heal would hash it: the provider has offloaded it since.
    const sha256 = vi.fn(async (path: string) => sha256FileBase64(path));
    const offloaded = join(dst.directory, "Demo.mp4");
    const report = await heal({
      fs: { sha256, evicted: async (paths) => new Set(paths.filter((p) => p === offloaded)) },
    });
    expect(report).toMatchObject({ healed: 0, waiting: 1 });
    expect(sha256).not.toHaveBeenCalled();
    expect(await readdir(journalDir)).toHaveLength(1);

    // Downloaded: the same heal finishes the move.
    expect(await heal({ fs: { evicted: async () => new Set() } })).toMatchObject({
      healed: 1,
      waiting: 0,
    });
  });

  it("a crash after the staged copy is verified heals from the scratch folder", async () => {
    const item = await seedItem(src.directory);
    const target: MoveSide = { ...dst, scratch: join(root, "scratch", "dst") };
    await expect(
      moveItem(
        { source: src, target, id: item.id },
        deps({
          hooks: {
            after: (at) => {
              if (at === "media-verified") throw new SimulatedCrash(at);
            },
          },
        }),
      ),
    ).rejects.toBeInstanceOf(SimulatedCrash);
    await rm(join(src.directory, "Demo.mp4"));
    await heal();
    expect(await copiesOf(item.assetId)).toEqual([{ dir: dst.directory, id: "Demo" }]);
    expect(await readFile(join(dst.directory, "Demo.mp4"))).toEqual(item.media);
    expect(await readdir(join(root, "scratch", "dst", "tmp")).catch(() => [])).toEqual([]);
  });
});

describe("moveItem — the source goes only while it is what was copied (NIW2-912 review)", () => {
  const syncedTarget = (): MoveSide => ({ ...dst, scratch: join(root, "scratch", "dst") });
  const fixedTime = new Date(1_700_000_000_000);

  it("a provider that gives the placed file a new inode right after the rename does not fail the move: the bytes are what is verified", async () => {
    const item = await seedItem(src.directory);
    const finalPath = join(dst.directory, "Demo.mp4");
    // The provider re-creates the file it was just handed: same bytes, another inode.
    seen.afterRename = async (to) => {
      if (to !== finalPath) return;
      seen.afterRename = null; // once: the replacement is a rename too
      await replaceWith(finalPath, item.media);
    };
    const outcome = await moveItem({ source: src, target: syncedTarget(), id: item.id }, deps());
    expect(outcome).toEqual({ ok: true, id: "Demo", newId: "Demo", mode: "copied" });
    expect(await readFile(finalPath)).toEqual(item.media);
    expect(await filesOf(src.directory, "Demo")).toEqual([]);
    expect(await readdir(journalDir)).toEqual([]);
  });

  it("C1: a source replaced by another file of the same size and mtime is kept (identity before size and mtime)", async () => {
    const item = await seedItem(src.directory);
    const path = join(src.directory, "Demo.mp4");
    await utimes(path, fixedTime, fixedTime);
    const theirs = randomBytes(item.media.length);
    const outcome = await moveItem(
      { source: src, target: syncedTarget(), id: item.id },
      deps({
        hooks: {
          after: async (step) => {
            if (step === "committed") await replaceWith(path, theirs, fixedTime);
          },
        },
      }),
    );
    expect(outcome).toMatchObject({ ok: true, keptOriginal: "source-changed" });
    expect(await readFile(path)).toEqual(theirs);
    expect(await journalReasonOnDisk()).toBe("source media changed after the move committed");
  });

  it("C2: a target copy replaced after it was verified keeps the source (the delete re-checks the target)", async () => {
    const item = await seedItem(src.directory);
    const target = syncedTarget();
    const finalPath = join(dst.directory, "Demo.mp4");
    const foreign = randomBytes(item.media.length);
    const outcome = await moveItem(
      { source: src, target, id: item.id },
      deps({
        hooks: {
          // Between the verification and the delete: freshness writes, the journal, the hook.
          after: async (step) => {
            if (step === "committed") await replaceWith(finalPath, foreign);
          },
        },
      }),
    );
    expect(outcome).toMatchObject({ ok: true, keptOriginal: "source-changed" });
    expect(await readFile(join(src.directory, "Demo.mp4"))).toEqual(item.media);
    expect(await readFile(finalPath)).toEqual(foreign); // never touched by the move
    expect(await journalReasonOnDisk()).toBe(
      "source or target media changed just before the source was removed",
    );
  });

  it("C2: a source replaced right after its bytes were compared is kept (the delete re-checks the source)", async () => {
    const item = await seedItem(src.directory);
    const path = join(src.directory, "Demo.mp4");
    let committed = false;
    const theirs = randomBytes(item.media.length);
    const outcome = await moveItem(
      { source: src, target: syncedTarget(), id: item.id },
      deps({
        fs: {
          sha256: async (file) => {
            const hash = await sha256FileBase64(file);
            // A provider swaps the file just after the comparison read the old one.
            if (committed && file === path) {
              committed = false;
              await replaceWith(path, theirs);
            }
            return hash;
          },
        },
        hooks: {
          after: async (step) => {
            if (step === "committed") {
              committed = true;
              const later = new Date(Date.now() + 60_000);
              await utimes(path, later, later); // only the mtime moved: the bytes get compared
            }
          },
        },
      }),
    );
    expect(outcome).toMatchObject({ ok: true, keptOriginal: "source-changed" });
    expect(await readFile(path)).toEqual(theirs);
  });

  it("C3: a companion changed after the copy keeps the whole source, media included", async () => {
    const item = await seedItem(src.directory);
    const transcript = join(src.directory, ".kaipu", "Demo.transcript.json");
    const outcome = await moveItem(
      { source: src, target: syncedTarget(), id: item.id },
      deps({
        hooks: {
          after: async (step) => {
            if (step === "committed") await writeFile(transcript, '{"segments":["new"]}');
          },
        },
      }),
    );
    expect(outcome).toMatchObject({ ok: true, keptOriginal: "source-changed" });
    expect(await readFile(join(src.directory, "Demo.mp4"))).toEqual(item.media);
    expect(await readFile(transcript, "utf-8")).toBe('{"segments":["new"]}');
    expect(await filesOf(src.directory, "Demo")).toContain("Demo.webcam.mp4");
    expect(await journalReasonOnDisk()).toBe(
      "source file Demo.transcript.json changed after the move committed",
    );
  });

  it("C3: an asset changed, and an asset added, after the copy keep the source", async () => {
    for (const change of ["changed", "added"] as const) {
      await rm(root, { recursive: true, force: true });
      await mkdir(src.directory, { recursive: true });
      await mkdir(dst.directory, { recursive: true });
      const item = await seedItem(src.directory);
      const assets = join(src.directory, ".kaipu", "Demo.assets");
      const outcome = await moveItem(
        { source: src, target: syncedTarget(), id: item.id },
        deps({
          hooks: {
            after: async (step) => {
              if (step !== "committed") return;
              if (change === "changed") await writeFile(join(assets, "slide.png"), "new png!!!");
              else await writeFile(join(assets, "late.png"), "late");
            },
          },
        }),
      );
      expect(outcome, change).toMatchObject({ ok: true, keptOriginal: "source-changed" });
      expect(await readFile(join(src.directory, "Demo.mp4")), change).toEqual(item.media);
      expect((await readdir(assets)).sort(), change).toContain(
        change === "changed" ? "slide.png" : "late.png",
      );
    }
  });

  it("C4: into a synced target the webcam track and the assets are staged outside it and renamed in", async () => {
    const item = await seedItem(src.directory);
    const target = syncedTarget();
    const scratch = join(root, "scratch", "dst");
    seen.created = [];
    seen.renames = [];
    const outcome = await moveItem({ source: src, target, id: item.id }, deps());
    expect(outcome).toMatchObject({ ok: true });
    const finals = [
      join(dst.directory, ".kaipu", "Demo.webcam.mp4"),
      join(dst.directory, ".kaipu", "Demo.assets", "slide.png"),
    ];
    // Nothing was created under a final name in the target: only a rename from the scratch put it.
    for (const final of finals) {
      expect(seen.created, final).not.toContain(final);
      expect(
        seen.renames.filter((r) => r.to === final && r.from.startsWith(scratch)),
        final,
      ).toHaveLength(1);
    }
    expect(await readFile(finals[0]!)).toEqual(item.webcam);
    expect(await readFile(finals[1]!, "utf-8")).toBe("png");
  });

  it("C4: control: into a plain target the webcam track is written under its own name", async () => {
    const item = await seedItem(src.directory);
    seen.created = [];
    await moveItem({ source: src, target: dst, id: item.id }, deps({ fs: { link: exdev } }));
    expect(seen.created).toContain(join(dst.directory, ".kaipu", "Demo.webcam.mp4"));
  });

  it("C4: control: into a plain target the assets are copied under their own name (the recorder sees what a synced target must not)", async () => {
    const item = await seedItem(src.directory);
    seen.created = [];
    await moveItem({ source: src, target: dst, id: item.id }, deps({ fs: { link: exdev } }));
    // Without this the "not.toContain(final)" check of the synced test could pass because the
    // recorder never sees an asset copy at all.
    expect(
      seen.created.some((path) => path.startsWith(join(dst.directory, ".kaipu", "Demo.assets"))),
    ).toBe(true);
  });

  for (const synced of [false, true]) {
    for (const file of [
      [".kaipu", "Demo.edit.json"],
      [".kaipu", "Demo.assets", "slide.png"],
    ]) {
      it(`Y1: a small ${file.at(-1)} copied ${synced ? "into a synced target " : ""}is checked by its bytes before the source goes, not by its size`, async () => {
        const item = await seedItem(src.directory);
        const target = synced ? syncedTarget() : dst;
        const finalPath = join(dst.directory, ...file);
        const scratch = join(root, "scratch", "dst");
        // The copy of this one file comes back with other bytes of the same size.
        const outcome = moveItem(
          { source: src, target, id: item.id },
          deps({
            fs: {
              link: exdev,
              sha256: async (path) =>
                path === finalPath || (path.startsWith(scratch) && path.endsWith(file.at(-1)!))
                  ? "other-bytes"
                  : sha256FileBase64(path),
            },
          }),
        );
        expect(await outcome).toEqual({ ok: false, id: "Demo", reason: "io" });
        // Nothing was deleted from the source.
        expect(await readFile(join(src.directory, "Demo.mp4"))).toEqual(item.media);
        expect(await readFile(join(src.directory, ...file), "utf-8").catch(() => "")).not.toBe("");
        expect(await filesOf(dst.directory, "Demo")).toEqual([]);
      });
    }
  }

  it("C6: the move reads the source through a vault that asks the provider, before its own preflight", async () => {
    const item = await seedItem(src.directory);
    const source: MoveSide = { ...src, scratch: join(root, "scratch", "src") };
    const asked: string[][] = [];
    await moveItem(
      { source, target: syncedTarget(), id: item.id },
      deps({
        fs: {
          evicted: async (paths) => {
            asked.push(paths);
            return new Set();
          },
        },
      }),
    );
    // `describe` asks about the media alone (a poster at most); the preflight asks about every
    // companion. The first ask is the describe: it already went through the probe.
    expect(asked[0]!.some((path) => path.endsWith("Demo.edit.json"))).toBe(false);
    expect(asked[0]!.some((path) => path.endsWith("Demo.mp4"))).toBe(true);
    expect(asked.some((paths) => paths.some((path) => path.endsWith("Demo.edit.json")))).toBe(true);
  });

  it("heal: a source replaced after the checks, before the delete, is kept and surfaced", async () => {
    const item = await seedItem(src.directory);
    const path = join(src.directory, "Demo.mp4");
    await utimes(path, fixedTime, fixedTime);
    await expect(
      moveItem(
        { source: src, target: dst, id: item.id },
        deps({
          fs: { link: exdev },
          hooks: {
            after: (at) => {
              if (at === "media-placed") throw new SimulatedCrash(at);
            },
          },
        }),
      ),
    ).rejects.toBeInstanceOf(SimulatedCrash);
    const theirs = randomBytes(item.media.length);
    let swapped = false;
    const report = await heal({
      fs: {
        sha256: async (file) => {
          const hash = await sha256FileBase64(file);
          // The target copy is hashed after the source was looked at: the swap lands in between.
          if (!swapped && file.startsWith(dst.directory)) {
            swapped = true;
            await replaceWith(path, theirs, fixedTime);
          }
          return hash;
        },
      },
    });
    expect(swapped).toBe(true);
    expect(report.healed).toBe(0);
    expect(report.quarantined).toHaveLength(1);
    expect(await readFile(path)).toEqual(theirs);
  });
});

describe("healing a target file that is not proven the copy (NIW2-912)", () => {
  const fixedTime = new Date(1_700_000_000_000);
  it("a file delivered under the target's name while it was being hashed is not removed", async () => {
    const item = await seedItem(src.directory);
    const path = join(src.directory, "Demo.mp4");
    await utimes(path, fixedTime, fixedTime);
    await expect(
      moveItem(
        { source: src, target: dst, id: item.id },
        deps({
          fs: { link: exdev },
          hooks: {
            after: (at) => {
              if (at === "media-placed") throw new SimulatedCrash(at);
            },
          },
        }),
      ),
    ).rejects.toBeInstanceOf(SimulatedCrash);
    const targetPath = join(dst.directory, "Demo.mp4");
    // A partial copy: it holds other bytes than the journal's hash, so it is not the copy.
    await replaceWith(targetPath, randomBytes(item.media.length), fixedTime);
    const delivered = randomBytes(item.media.length);
    let swapped = false;
    const report = await heal({
      fs: {
        sha256: async (file) => {
          const hash = await sha256FileBase64(file);
          // The provider delivers another file under the name once the hash is taken.
          if (!swapped && file === targetPath) {
            swapped = true;
            await replaceWith(targetPath, delivered, new Date(fixedTime.getTime() + 60_000));
          }
          return hash;
        },
      },
    });
    expect(swapped).toBe(true);
    expect(report.healed).toBe(0);
    expect(await readFile(targetPath)).toEqual(delivered);
    expect(await readFile(path)).toEqual(item.media);
  });
});

describe("a failure after the commit never reports a finished move that is not (NIW2-912 second review)", () => {
  it.skipIf(!enforcesPermissions)(
    "Y2: when healing cannot take the source away, the outcome says the original stayed and the journal is kept",
    async () => {
      const item = await seedItem(src.directory);
      const outcome = await moveItem(
        { source: src, target: dst, id: item.id },
        deps({
          fs: { link: exdev },
          hooks: {
            after: async (step) => {
              if (step !== "committed") return;
              // The target holds the item; the source folder now refuses deletions, and the
              // move itself fails: the heal that runs in its catch cannot finish either.
              await chmod(src.directory, 0o500);
              throw new Error("boom after the commit");
            },
          },
        }),
        // Restored even when the move throws: a read-only folder would break the cleanup.
      ).finally(() => chmod(src.directory, 0o700));

      expect(outcome).toMatchObject({ ok: true, id: "Demo", keptOriginal: "not-removed" });
      expect(await readFile(join(src.directory, "Demo.mp4"))).toEqual(item.media);
      expect(await readFile(join(dst.directory, "Demo.mp4"))).toEqual(item.media);
      expect(await readdir(journalDir)).toHaveLength(1);
    },
  );

  it("Y2: control: when healing finishes the move, the outcome is a plain success", async () => {
    const item = await seedItem(src.directory);
    const outcome = await moveItem(
      { source: src, target: dst, id: item.id },
      deps({
        fs: { link: exdev },
        hooks: {
          after: (step) => {
            if (step === "committed") throw new Error("boom after the commit");
          },
        },
      }),
    );
    expect(outcome).toMatchObject({ ok: true, id: "Demo" });
    expect(outcome).not.toHaveProperty("keptOriginal");
    expect(await filesOf(src.directory, "Demo")).toEqual([]);
    expect(await readdir(journalDir)).toEqual([]);
  });
});

describe("healing deletes the source only against what the journal recorded (NIW2-912 second review)", () => {
  const fixedTime = new Date(1_700_000_000_000);
  const forceCopy = { link: exdev };

  /** A copy that crashed right after the media was placed, so the source is still whole. */
  async function crashAfterCopy(): Promise<Seeded> {
    const item = await seedItem(src.directory);
    await utimes(join(src.directory, "Demo.mp4"), fixedTime, fixedTime);
    await expect(
      moveItem(
        { source: src, target: dst, id: item.id },
        deps({
          fs: forceCopy,
          hooks: {
            after: (step) => {
              if (step === "media-placed") throw new SimulatedCrash(step);
            },
          },
        }),
      ),
    ).rejects.toBeInstanceOf(SimulatedCrash);
    return item;
  }

  it("X1: a source replaced between the crash and the recovery, with the same size and mtime, is kept", async () => {
    const item = await crashAfterCopy();
    const path = join(src.directory, "Demo.mp4");
    const theirs = randomBytes(item.media.length);
    await replaceWith(path, theirs, fixedTime);

    const report = await heal();

    expect(report.healed).toBe(0);
    expect(report.quarantined).toHaveLength(1);
    expect(await readFile(path)).toEqual(theirs);
    expect(await stat(join(src.directory, ".kaipu", "Demo.json"))).toBeTruthy();
    expect((await journalOnDisk()).journal.quarantined).toBe(
      "source media is not the file that was copied",
    );
  });

  it("X1: the journal records the source's identity before the first byte is copied", async () => {
    await crashAfterCopy();
    const { journal } = await journalOnDisk();
    const info = await stat(join(src.directory, "Demo.mp4"), { bigint: true });
    expect(journal.sourceStamp).toEqual({
      dev: info.dev.toString(),
      ino: info.ino.toString(),
      size: info.size.toString(),
      mtimeNs: info.mtimeNs.toString(),
    });
  });

  it("X1/X2: a journal without the recorded stamps keeps the whole source and surfaces the move", async () => {
    const item = await crashAfterCopy();
    const { name, journal } = await journalOnDisk();
    delete journal.sourceStamp;
    delete journal.companions;
    await writeFile(join(journalDir, name), JSON.stringify(journal));

    const report = await heal();

    expect(report.healed).toBe(0);
    expect(report.quarantined).toHaveLength(1);
    expect(await readFile(join(src.directory, "Demo.mp4"))).toEqual(item.media);
    expect(await stat(join(src.directory, ".kaipu", "Demo.json"))).toBeTruthy();
    expect(await stat(join(src.directory, ".kaipu", "Demo.webcam.mp4"))).toBeTruthy();
  });

  describe("a journal is a file on disk: nothing it says may point a delete elsewhere", () => {
    const tamper: [string, (journal: MoveJournal) => void][] = [
      [
        "a companion path that climbs out of the source folder",
        (journal) => {
          journal.companions!.files.push(["../outside.txt", null]);
        },
      ],
      [
        "an absolute companion path",
        (journal) => {
          journal.companions!.files.push([join(root, "outside.txt"), null]);
        },
      ],
      [
        "a companion stamp whose fields are not strings",
        (journal) => {
          journal.companions!.files[0] = [
            journal.companions!.files[0]![0],
            { dev: 1, ino: 2, size: 3, mtimeNs: 4 } as never,
          ];
        },
      ],
      [
        "a malformed source stamp",
        (journal) => {
          journal.sourceStamp = { dev: "x", ino: "1", size: "1", mtimeNs: "1" };
        },
      ],
    ];

    it.each(tamper)("%s keeps the whole source and quarantines the move", async (_name, edit) => {
      const item = await crashAfterCopy();
      const outside = join(root, "outside.txt");
      await writeFile(outside, "not part of any item");
      const { name, journal } = await journalOnDisk();
      edit(journal);
      await writeFile(join(journalDir, name), JSON.stringify(journal));

      const report = await heal();

      expect(report.healed).toBe(0);
      expect(report.quarantined).toHaveLength(1);
      expect(await readFile(outside, "utf-8")).toBe("not part of any item");
      expect(await readFile(join(src.directory, "Demo.mp4"))).toEqual(item.media);
      expect(await stat(join(src.directory, ".kaipu", "Demo.json"))).toBeTruthy();
    });
  });

  it("X2: a companion changed after the crash is not the baseline: the whole source is kept", async () => {
    const item = await crashAfterCopy();
    const canvas = join(src.directory, ".kaipu", "Demo.canvas.json");
    await writeFile(canvas, '{"items":[{"added":"after the crash"}]}');

    const report = await heal();

    expect(report.healed).toBe(0);
    expect(report.quarantined).toHaveLength(1);
    expect(await readFile(canvas, "utf-8")).toBe('{"items":[{"added":"after the crash"}]}');
    expect(await readFile(join(src.directory, "Demo.mp4"))).toEqual(item.media);
    expect((await journalOnDisk()).journal.quarantined).toBe(
      "source file Demo.canvas.json changed after the move committed",
    );
  });

  it("X2: an asset added after the crash is kept with everything else", async () => {
    await crashAfterCopy();
    const added = join(src.directory, ".kaipu", "Demo.assets", "new.png");
    await writeFile(added, "added after the crash");

    const report = await heal();

    expect(report.quarantined).toHaveLength(1);
    expect(await readFile(added, "utf-8")).toBe("added after the crash");
    expect(await stat(join(src.directory, "Demo.mp4"))).toBeTruthy();
  });

  it("control: nothing changed since the journal, so the source goes as before", async () => {
    await crashAfterCopy();
    const report = await heal();
    expect(report.healed).toBe(1);
    expect(await filesOf(src.directory, "Demo")).toEqual([]);
  });

  it.skipIf(!enforcesPermissions)(
    "X4: a companion that cannot be removed keeps the record and the journal, and the outcome says the original stayed",
    async () => {
      const item = await seedItem(src.directory);
      const meta = join(src.directory, ".kaipu");
      const outcome = await moveItem(
        { source: src, target: dst, id: item.id },
        deps({
          fs: forceCopy,
          hooks: {
            after: async (step) => {
              // The media is gone; the folder of the small files now refuses deletions.
              if (step === "source-media-deleted") await chmod(meta, 0o500);
            },
          },
        }),
        // Restored even when the move throws: a read-only folder would break the cleanup.
      ).finally(() => chmod(meta, 0o700));

      expect(outcome).toMatchObject({ ok: true, keptOriginal: "not-removed" });
      expect(await stat(join(meta, "Demo.json"))).toBeTruthy();
      const { journal } = await journalOnDisk();
      expect(journal.quarantined).toMatch(/^source file .+ could not be removed/);
    },
  );

  it.skipIf(!enforcesPermissions)(
    "X4b: a companion the post-commit heal cannot remove is reported as not removed, not as changed",
    async () => {
      const item = await seedItem(src.directory);
      const meta = join(src.directory, ".kaipu");
      const outcome = await moveItem(
        { source: src, target: dst, id: item.id },
        deps({
          fs: forceCopy,
          hooks: {
            after: async (step) => {
              if (step !== "media-placed") return;
              // The move fails after its commit, and the small files refuse deletions.
              await chmod(meta, 0o500);
              throw new Error("boom");
            },
          },
        }),
      ).finally(() => chmod(meta, 0o700));

      expect(outcome).toMatchObject({ ok: true, keptOriginal: "not-removed" });
      expect(await stat(join(meta, "Demo.json"))).toBeTruthy();
      const { journal } = await journalOnDisk();
      expect(journal.quarantined).toMatch(/^source file .+ could not be removed/);
    },
  );
});

describe("moveItem — a synced target never sees a temp file (NIW2-912)", () => {
  const isTemp = (path: string): boolean => /\.(tmp|part)$/.test(path);
  const insideTarget = (path: string): boolean => path.startsWith(dst.directory + sep);
  const tempsInTarget = (): string[] => [
    ...seen.created.filter((path) => insideTarget(path) && isTemp(path)),
    ...seen.renames
      .filter((r) => insideTarget(r.from) && insideTarget(r.to) && isTemp(r.from))
      .map((r) => r.from),
  ];

  afterEach(() => setStagingResolver(() => null));

  it("the target's tag registry, sidecar and freshness stamp are staged in its scratch folder", async () => {
    const item = await seedItem(src.directory);
    const scratch = join(root, "scratch", "dst");
    const target: MoveSide = { ...dst, scratch };
    setStagingResolver((path) => (insideTarget(path) ? join(scratch, "tmp") : null));
    seen.created = [];
    seen.renames = [];

    const outcome = await moveItem(
      { source: src, target, id: item.id },
      deps({ fs: { link: exdev } }),
    );

    expect(outcome).toMatchObject({ ok: true, mode: "copied" });
    expect(tempsInTarget()).toEqual([]);
    expect(
      seen.renames.filter((r) => r.from.startsWith(join(scratch, "tmp")) && insideTarget(r.to))
        .length,
    ).toBeGreaterThanOrEqual(3);
    const stamped = JSON.parse(
      await readFile(join(dst.directory, ".kaipu", "Demo.edit.meta.json"), "utf-8"),
    );
    const now = await stat(join(dst.directory, "Demo.mp4"));
    expect(stamped).toMatchObject({ sourceSizeBytes: now.size, sourceMtimeMs: now.mtimeMs });
    expect(await readdir(join(dst.directory, ".kaipu"))).toContain("tags.json");
  });

  it("control: without staging, the same move writes its temp files beside the target's", async () => {
    const item = await seedItem(src.directory);
    seen.created = [];
    seen.renames = [];

    await moveItem({ source: src, target: dst, id: item.id }, deps({ fs: { link: exdev } }));

    expect(tempsInTarget().length).toBeGreaterThan(0);
  });
});

describe("moveItem — refusals that touch nothing", () => {
  it("refuses an item whose sidecar cannot be read (metadataIssue)", async () => {
    await seedItem(src.directory);
    await writeFile(join(src.directory, ".kaipu", "Demo.json"), "{ truncated");
    const outcome = await moveItem({ source: src, target: dst, id: "Demo" }, deps());
    expect(outcome).toMatchObject({ ok: false, reason: "metadata-issue" });
    expect(await readFile(join(src.directory, ".kaipu", "Demo.json"), "utf-8")).toBe("{ truncated");
    expect(await filesOf(dst.directory, "Demo")).toEqual([]);
  });

  it("refuses a disconnected destination", async () => {
    await seedItem(src.directory);
    const gone = { workspaceId: "ws-gone", directory: join(root, "unplugged") };
    const outcome = await moveItem({ source: src, target: gone, id: "Demo" }, deps());
    expect(outcome).toMatchObject({ ok: false, reason: "target-unavailable" });
    await expect(stat(gone.directory)).rejects.toThrow();
  });

  it("refuses when the target's tag registry cannot be trusted", async () => {
    await seedItem(src.directory);
    await mkdir(join(dst.directory, ".kaipu"), { recursive: true });
    await writeFile(join(dst.directory, ".kaipu", "tags.json"), "not json");
    const outcome = await moveItem({ source: src, target: dst, id: "Demo" }, deps());
    expect(outcome).toMatchObject({ ok: false, reason: "tags-unreadable" });
    expect(await filesOf(dst.directory, "Demo")).toEqual([]);
  });

  it("refuses an item dragged under 10 s ago, and removes older drag copies first", async () => {
    await seedItem(src.directory);
    let now = 1_000_000;
    const ledger = new DragLedger(() => now);
    const dragDir = join(src.directory, ".kaipu", "drag", "u1");
    await mkdir(dragDir, { recursive: true });
    await writeFile(join(dragDir, "Demo take.mp4"), "bytes");
    ledger.record({ workspaceId: src.workspaceId, itemId: "Demo", dir: dragDir });

    now += 5_000;
    const early = await moveItem(
      { source: src, target: dst, id: "Demo" },
      deps({ dragLedger: ledger }),
    );
    expect(early).toMatchObject({ ok: false, reason: "dragged-just-now" });

    now += 10_000;
    const later = await moveItem(
      { source: src, target: dst, id: "Demo" },
      deps({ dragLedger: ledger }),
    );
    expect(later).toMatchObject({ ok: true });
    await expect(stat(dragDir)).rejects.toThrow();
  });
});

describe("moveItem — tags", () => {
  it("maps tags by slug to the target's, and creates the missing ones with name and color", async () => {
    const target = new VaultTagRepository(
      () => new LibraryVault(dst.directory),
      () => "d-dst",
    );
    const existing = await target.create("client x", "lime");
    const item = await seedItem(src.directory);
    await moveItem({ source: src, target: dst, id: item.id }, deps());

    const live = await target.liveTags();
    const draft = live.find((t) => t.slug === "draft");
    expect(draft).toMatchObject({ name: "Draft", color: "amber" });
    expect(live.filter((t) => t.slug === existing.slug)).toHaveLength(1);
    const moved = JSON.parse(await readFile(join(dst.directory, ".kaipu", "Demo.json"), "utf-8"));
    expect(moved.tagIds).toEqual([existing.id, draft!.id]);
    expect(moved.tagNames).toEqual(["client x", "Draft"]);
  });
});

describe("the item lock", () => {
  it("waits for a writer in flight; a write queued behind the move finds the item gone", async () => {
    await seedItem(src.directory);
    const order: string[] = [];
    let release!: () => void;
    const writer = withItemLock(src.workspaceId, "Demo", async () => {
      order.push("save-start");
      await new Promise<void>((resolve) => (release = resolve));
      order.push("save-end");
    });
    const move = moveItem({ source: src, target: dst, id: "Demo" }, deps()).then((outcome) => {
      order.push("move-done");
      return outcome;
    });
    // A save the editor queues after the move asked for the lock.
    const late = withItemLock(src.workspaceId, "Demo", async () => {
      if (!(await new LibraryVault(src.directory).hasMedia("Demo"))) {
        throw new ItemMovedError("Demo");
      }
      order.push("late-wrote");
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(order).toEqual(["save-start"]);
    release();
    await writer;
    expect(await move).toMatchObject({ ok: true });
    await expect(late).rejects.toBeInstanceOf(ItemMovedError);
    expect(order).toEqual(["save-start", "save-end", "move-done"]);
    expect(await filesOf(src.directory, "Demo")).toEqual([]);
  });
});

describe("crash at each step, then healing", () => {
  for (const mode of ["linked", "copied"] as const) {
    for (const step of MOVE_STEPS) {
      if (mode === "linked" && (step === "media-copied" || step === "media-verified")) continue;
      it(`${mode}: after ${step} leaves exactly one listed, intact copy`, async () => {
        const item = await seedItem(src.directory);
        const crash = (at: MoveStep) => {
          if (at === step) throw new SimulatedCrash(at);
        };
        await expect(
          moveItem(
            { source: src, target: dst, id: item.id },
            deps({
              hooks: { after: crash },
              ...(mode === "copied" ? { fs: { link: exdev } } : {}),
            }),
          ),
        ).rejects.toBeInstanceOf(SimulatedCrash);

        const report = await heal();
        expect(report.quarantined).toEqual([]);
        expect(await readdir(journalDir)).toEqual([]);
        const copies = await copiesOf(item.assetId);
        expect(copies).toHaveLength(1);
        const [only] = copies;
        expect(await readFile(join(only!.dir, `${only!.id}.mp4`))).toEqual(item.media);
        // The transcript stays with the surviving copy, rolled back or forward.
        expect(
          await readFile(join(only!.dir, ".kaipu", `${only!.id}.transcript.json`), "utf-8"),
        ).toBe('{"schemaVersion":1,"segments":[]}');
        // Rolled back or forward, the other side holds no file of the item.
        const other = only!.dir === src.directory ? dst.directory : src.directory;
        expect(await filesOf(other, "Demo")).toEqual([]);
      });
    }
  }

  it("rolls forward when the app died between the media placement and the journal update", async () => {
    const item = await seedItem(src.directory);
    await expect(
      moveItem(
        { source: src, target: dst, id: item.id },
        deps({
          hooks: {
            after: (at) => {
              if (at === "media-placed") throw new SimulatedCrash(at);
            },
          },
        }),
      ),
    ).rejects.toBeInstanceOf(SimulatedCrash);
    const [entry] = await readdir(journalDir);
    const journal = JSON.parse(await readFile(join(journalDir, entry!), "utf-8")) as MoveJournal;
    expect(journal.phase).toBe("copying");
    await heal();
    expect(await copiesOf(item.assetId)).toEqual([{ dir: dst.directory, id: "Demo" }]);
  });
});

describe("healing never deletes the only copy", () => {
  async function crashAt(step: MoveStep, link = exdev): Promise<MoveJournal> {
    await expect(
      moveItem(
        { source: src, target: dst, id: "Demo" },
        deps({
          fs: { link },
          hooks: {
            after: (at) => {
              if (at === step) throw new SimulatedCrash(at);
            },
          },
        }),
      ),
    ).rejects.toBeInstanceOf(SimulatedCrash);
    const [entry] = await readdir(journalDir);
    return JSON.parse(await readFile(join(journalDir, entry!), "utf-8")) as MoveJournal;
  }

  it("cleans a truncated target next to an intact source", async () => {
    const item = await seedItem(src.directory);
    await crashAt("companions-copied");
    await writeFile(join(dst.directory, "Demo.mp4"), item.media.subarray(0, 100));
    await heal();
    expect(await copiesOf(item.assetId)).toEqual([{ dir: src.directory, id: "Demo" }]);
    expect(await filesOf(dst.directory, "Demo")).toEqual([]);
  });

  it("never reads a transcript file as the record of an interrupted reservation", async () => {
    const item = await seedItem(src.directory);
    await crashAt("journal-written");
    // A file that merely names the same asset must not be taken for a record without media.
    const stray = join(dst.directory, ".kaipu", "Stray.transcript.json");
    await mkdir(join(dst.directory, ".kaipu"), { recursive: true });
    await writeFile(stray, JSON.stringify({ assetId: item.assetId, segments: [] }));
    await heal();
    expect(await readFile(stray, "utf-8")).toContain(item.assetId);
    expect(await copiesOf(item.assetId)).toEqual([{ dir: src.directory, id: "Demo" }]);
  });

  it("keeps an unverifiable target when the source is gone, and surfaces the entry", async () => {
    const item = await seedItem(src.directory);
    await crashAt("companions-copied");
    await writeFile(join(dst.directory, "Demo.mp4"), item.media.subarray(0, 100));
    await rm(join(src.directory, "Demo.mp4"));
    const report = await heal();
    expect(report.quarantined).toHaveLength(1);
    expect(await readFile(join(dst.directory, "Demo.mp4"))).toEqual(item.media.subarray(0, 100));
    // A second run does not act on a quarantined entry either.
    expect((await heal()).quarantined).toHaveLength(1);
    expect(await readdir(journalDir)).toHaveLength(1);
  });

  it("places a verified copy left in staging when neither side has the media", async () => {
    const item = await seedItem(src.directory);
    await crashAt("media-verified");
    await rm(join(src.directory, "Demo.mp4"));
    await heal();
    expect(await copiesOf(item.assetId)).toEqual([{ dir: dst.directory, id: "Demo" }]);
    expect(await readFile(join(dst.directory, "Demo.mp4"))).toEqual(item.media);
  });

  it("rebuilds a missing target record from the source record when rolling forward", async () => {
    const item = await seedItem(src.directory);
    await crashAt("media-placed");
    await rm(join(dst.directory, ".kaipu", "Demo.json"));
    await heal();
    const moved = await new LibraryVault(dst.directory).describe("Demo");
    expect(moved?.assetId).toBe(item.assetId);
    expect(await filesOf(src.directory, "Demo")).toEqual([]);
  });

  it("Y1: a target with the journal's size and mtime but other bytes is never taken for the copy", async () => {
    const item = await seedItem(src.directory);
    const when = new Date(1_700_000_000_000);
    await utimes(join(src.directory, "Demo.mp4"), when, when);
    await crashAt("media-placed");
    // Same size, same mtime: only a content check can tell it from the verified copy.
    const target = join(dst.directory, "Demo.mp4");
    await writeFile(target, randomBytes(item.media.length));
    await utimes(target, when, when);

    const report = await heal();

    // The source is the only intact copy: it stays, whole, and the lookalike is not rolled forward.
    expect(await readFile(join(src.directory, "Demo.mp4"))).toEqual(item.media);
    expect(await stat(join(src.directory, ".kaipu", "Demo.json"))).toBeTruthy();
    // The move is rolled back, not forward: the entry is healed with nothing quarantined, the
    // lookalike we placed is removed from the target (its journal and our record say it is ours),
    // and the journal is closed.
    expect(report).toEqual({ healed: 1, waiting: 0, quarantined: [] });
    await expect(stat(target)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readdir(journalDir)).toEqual([]);
    expect(await copiesOf(item.assetId)).toEqual([{ dir: src.directory, id: "Demo" }]);
  });

  it("waits while a workspace is not connected", async () => {
    await seedItem(src.directory);
    await crashAt("media-placed");
    const report = await heal({
      resolve: async (side) => (side.workspaceId === dst.workspaceId ? null : side.directory),
    });
    expect(report).toMatchObject({ healed: 0, waiting: 1 });
    expect(await readdir(journalDir)).toHaveLength(1);
  });
});

describe("review findings on a move (PR 479)", () => {
  async function crashAfterPlacement(): Promise<void> {
    await expect(
      moveItem(
        { source: src, target: dst, id: "Demo" },
        deps({
          hooks: {
            after: (at) => {
              if (at === "media-placed") throw new SimulatedCrash(at);
            },
          },
        }),
      ),
    ).rejects.toBeInstanceOf(SimulatedCrash);
  }

  it("refuses an id that is not a plain stem, and never touches a file outside the workspace", async () => {
    await seedItem(src.directory);
    const outside = join(root, "outside.mp4");
    await writeFile(outside, "not yours");
    for (const id of ["../outside", "..", "a/b", ".hidden", ""]) {
      const outcome = await moveItem({ source: src, target: dst, id }, deps());
      expect(outcome).toEqual({ ok: false, id, reason: "not-found" });
    }
    expect(await readFile(outside, "utf-8")).toBe("not yours");
    // No record was minted outside the vault either.
    await expect(stat(join(root, "outside.json"))).rejects.toThrow();
    expect(await readdir(journalDir).catch(() => [])).toEqual([]);
  });

  it("healing leaves a different item that took the source stem alone", async () => {
    const item = await seedItem(src.directory);
    await crashAfterPlacement();
    // The stem is free again in the source (the app was closed, the item deleted) and a new
    // recording takes it before the roll-forward gets to run.
    await rm(join(src.directory, "Demo.mp4"));
    for (const name of await readdir(join(src.directory, ".kaipu"))) {
      if (name.startsWith("Demo")) {
        await rm(join(src.directory, ".kaipu", name), { recursive: true, force: true });
      }
    }
    await writeFile(join(src.directory, "Demo.mp4"), "a newer recording");
    await writeFile(
      join(src.directory, ".kaipu", "Demo.json"),
      JSON.stringify({ sidecarVersion: 2, assetId: "someone-else", title: "New" }),
    );

    const report = await heal();
    expect(report.quarantined).toEqual([]);
    expect(await readFile(join(src.directory, "Demo.mp4"), "utf-8")).toBe("a newer recording");
    expect(
      JSON.parse(await readFile(join(src.directory, ".kaipu", "Demo.json"), "utf-8")).assetId,
    ).toBe("someone-else");
    // The moved item is whole in the target, and the journal is done.
    expect((await new LibraryVault(dst.directory).describe("Demo"))?.assetId).toBe(item.assetId);
    expect(await readdir(journalDir)).toEqual([]);
  });

  it("healing keeps and surfaces a source whose edit project changed after the commit", async () => {
    const item = await seedItem(src.directory);
    await crashAfterPlacement();
    // The target was unplugged at the next start; the user kept editing the item in the source.
    const edited = join(src.directory, ".kaipu", "Demo.edit.json");
    await rm(edited);
    await writeFile(edited, '{"scene":2,"newer":true}');

    const report = await heal();
    expect(report.healed).toBe(0);
    expect(report.quarantined).toHaveLength(1);
    expect(await readFile(edited, "utf-8")).toBe('{"scene":2,"newer":true}');
    expect(await readFile(join(src.directory, "Demo.mp4"))).toEqual(item.media);
    expect(await readdir(journalDir)).toHaveLength(1);
  });

  it("healing keeps and surfaces a source whose media changed after the commit", async () => {
    await seedItem(src.directory);
    await crashAfterPlacement();
    await rm(join(src.directory, "Demo.mp4"));
    await writeFile(join(src.directory, "Demo.mp4"), "overwritten screenshot, longer than before");

    const report = await heal();
    expect(report.quarantined).toHaveLength(1);
    expect(await readFile(join(src.directory, "Demo.mp4"), "utf-8")).toBe(
      "overwritten screenshot, longer than before",
    );
    expect(await stat(join(src.directory, ".kaipu", "Demo.json"))).toBeTruthy();
  });

  it.skipIf(!enforcesPermissions)(
    "healing keeps the journal and the source record when the source media cannot be removed",
    async () => {
      await seedItem(src.directory);
      // A copy, so the source is a separate file; then the source folder refuses deletions.
      await expect(
        moveItem(
          { source: src, target: dst, id: "Demo" },
          deps({
            fs: { link: exdev },
            hooks: {
              after: (at) => {
                if (at === "media-placed") throw new SimulatedCrash(at);
              },
            },
          }),
        ),
      ).rejects.toBeInstanceOf(SimulatedCrash);
      await chmod(src.directory, 0o500);
      try {
        const report = await heal();
        expect(report).toMatchObject({ healed: 0, waiting: 1 });
        expect(await readdir(journalDir)).toHaveLength(1);
        expect(await stat(join(src.directory, ".kaipu", "Demo.json"))).toBeTruthy();
      } finally {
        await chmod(src.directory, 0o700);
      }
      // A later run, once the file can be removed, finishes the move.
      const later = await heal();
      expect(later.healed).toBe(1);
      expect(await filesOf(src.directory, "Demo")).toEqual([]);
    },
  );

  it("healing a move leaves other items' drag copies alone", async () => {
    await seedItem(src.directory);
    const otherDrag = join(src.directory, ".kaipu", "drag", "u-other");
    await mkdir(otherDrag, { recursive: true });
    await writeFile(join(otherDrag, "Other.mp4"), "being read by a drop target");
    await crashAfterPlacement();
    expect((await heal()).healed).toBe(1);
    expect(await readFile(join(otherDrag, "Other.mp4"), "utf-8")).toBe(
      "being read by a drop target",
    );
  });

  it.skipIf(!enforcesPermissions)(
    "reports a move whose post-commit healing throws as incomplete (the original stays), with the real mode",
    async () => {
      const item = await seedItem(src.directory);
      const outcome = await moveItem(
        { source: src, target: dst, id: "Demo" },
        deps({
          hooks: {
            // The media is placed (the commit); then the journal folder stops accepting writes.
            after: async (at) => {
              if (at !== "media-placed") return;
              await chmod(journalDir, 0o500);
              throw new Error("boom after the commit");
            },
          },
        }),
        // Restored even when the move throws: a read-only folder would break the cleanup.
      ).finally(() => chmod(journalDir, 0o700));
      expect(outcome).toEqual({
        ok: true,
        id: "Demo",
        newId: "Demo",
        mode: "linked",
        keptOriginal: "not-removed",
      });
      // The journal is left for the next healing run, which finishes the source side.
      expect((await heal()).healed).toBe(1);
      expect(await copiesOf(item.assetId)).toEqual([{ dir: dst.directory, id: "Demo" }]);
    },
  );
});
