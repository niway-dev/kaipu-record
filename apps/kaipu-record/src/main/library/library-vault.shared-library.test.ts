import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { lstat, mkdir, mkdtemp, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LibraryVault } from "./library-vault";

/** Synced workspaces, layer 3 (spec: shared library design, AC2, AC5, AC9). */
describe("LibraryVault — outside media in a synced workspace", () => {
  let directory: string;
  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "kaipu-shared-"));
    await mkdir(join(directory, ".kaipu"), { recursive: true });
  });
  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  const synced = () => new LibraryVault(directory, "ws-1", undefined, async () => new Set());
  const old = async (name: string, bytes = 16) => {
    const path = join(directory, name);
    await writeFile(path, Buffer.alloc(bytes));
    const past = new Date(Date.now() - 120_000);
    await utimes(path, past, past);
  };
  const seedRecord = (id: string, assetId = `asset-${id}`) =>
    writeFile(
      join(directory, ".kaipu", `${id}.json`),
      JSON.stringify({ sidecarVersion: 2, assetId, title: id }),
    );

  it("AC2: lists JPG, uppercase PNG and MOV as Not in the library yet, writing nothing", async () => {
    await old("photo.JPG");
    await old("pic.jpeg");
    await old("image.PNG");
    await old("clip.MOV");
    const items = await synced().list();
    expect(items.map((i) => i.id).sort()).toEqual(["clip", "image", "photo", "pic"]);
    for (const item of items) {
      expect(item.notInLibrary).toBe(true);
      expect(item.metadataIssue).toBeDefined();
    }
    const byId = Object.fromEntries(items.map((i) => [i.id, i]));
    expect(byId.photo).toMatchObject({ kind: "screenshot" });
    expect(byId.photo!.thumbnailUrl).toContain("screenshot");
    expect(byId.clip).toMatchObject({ kind: "recording", thumbnailUrl: null });
    const { readdir } = await import("node:fs/promises");
    expect(await readdir(join(directory, ".kaipu"))).toEqual([]);
  });

  it("AC2/AC7: a plain workspace still lists none of them", async () => {
    await old("photo.JPG");
    await old("clip.MOV");
    expect(await new LibraryVault(directory).list()).toEqual([]);
  });

  it("AC9: a video without its sidecar is Not in the library yet, then the normal item with the same id", async () => {
    await old("rec.mp4");
    const vault = synced();
    const before = await vault.list();
    expect(before).toHaveLength(1);
    expect(before[0]).toMatchObject({ id: "rec", notInLibrary: true });
    await seedRecord("rec", "the-id");
    const after = await vault.list();
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({ id: "rec", assetId: "the-id" });
    expect(after[0]!.notInLibrary).toBeUndefined();
  });
});

describe("LibraryVault.mediaFilePath", () => {
  it("serves an outside photo by stem in a synced workspace only", async () => {
    const directory = await mkdtemp(join(tmpdir(), "kaipu-shared-path-"));
    try {
      await writeFile(join(directory, "Photo.JPG"), "x");
      const synced = new LibraryVault(directory, "ws-1", undefined, async () => new Set());
      expect(await synced.mediaFilePath("Photo")).toBe(join(directory, "Photo.JPG"));
      expect(await new LibraryVault(directory).mediaFilePath("Photo")).toBe(
        join(directory, "Photo.mp4"),
      );
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("never serves or lists an outside symbolic link: its target may be anywhere", async () => {
    const directory = await mkdtemp(join(tmpdir(), "kaipu-shared-link-"));
    const elsewhere = await mkdtemp(join(tmpdir(), "kaipu-elsewhere-"));
    try {
      await writeFile(join(elsewhere, "secret.jpg"), "secret");
      await symlink(join(elsewhere, "secret.jpg"), join(directory, "Photo.JPG"));
      await writeFile(join(directory, "Real.JPG"), "x");
      const synced = new LibraryVault(directory, "ws-1", undefined, async () => new Set());
      expect(await synced.mediaFilePath("Photo")).toBe(join(directory, "Photo.mp4"));
      expect(await synced.mediaFilePath("Real")).toBe(join(directory, "Real.JPG"));
      expect((await synced.list()).map((r) => r.id)).toEqual(["Real"]);
    } finally {
      await rm(directory, { recursive: true, force: true });
      await rm(elsewhere, { recursive: true, force: true });
    }
  });

  it("counts media like list() does: outside files by stem, an exact item winning, in a synced folder only", async () => {
    const directory = await mkdtemp(join(tmpdir(), "kaipu-shared-count-"));
    try {
      for (const name of ["a.mp4", "b.MP4", "Photo.JPG", "Photo.png", "Same.mp4", "Same.JPG"]) {
        await writeFile(join(directory, name), "x");
      }
      const synced = new LibraryVault(directory, "ws-1", undefined, async () => new Set());
      expect(await synced.countMedia()).toBe(4); // a, b (outside), Photo, Same
      expect(await new LibraryVault(directory).countMedia()).toBe(3); // a.mp4, Photo.png, Same.mp4
      expect(await new LibraryVault(directory).countMedia({ includeOutside: true })).toBe(4);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("never serves an exact <id>.mp4 that is a symbolic link in a synced folder, but a plain vault is unchanged", async () => {
    const directory = await mkdtemp(join(tmpdir(), "kaipu-shared-exact-"));
    const elsewhere = await mkdtemp(join(tmpdir(), "kaipu-elsewhere-"));
    try {
      await writeFile(join(elsewhere, "secret.mp4"), "secret");
      await symlink(join(elsewhere, "secret.mp4"), join(directory, "clip.mp4"));
      await writeFile(join(directory, "real.mp4"), "x");
      const synced = new LibraryVault(directory, "ws-1", undefined, async () => new Set());
      const refused = await synced.mediaFilePath("clip");
      expect(refused).not.toBe(join(directory, "clip.mp4"));
      await expect(lstat(refused)).rejects.toThrow();
      expect(await synced.mediaFilePath("real")).toBe(join(directory, "real.mp4"));
      expect(await new LibraryVault(directory).mediaFilePath("clip")).toBe(
        join(directory, "clip.mp4"),
      );
    } finally {
      await rm(directory, { recursive: true, force: true });
      await rm(elsewhere, { recursive: true, force: true });
    }
  });

  it("does not count an outside symbolic link or folder", async () => {
    const directory = await mkdtemp(join(tmpdir(), "kaipu-shared-count2-"));
    const elsewhere = await mkdtemp(join(tmpdir(), "kaipu-elsewhere-"));
    try {
      await writeFile(join(elsewhere, "t.jpg"), "x");
      await symlink(join(elsewhere, "t.jpg"), join(directory, "Link.JPG"));
      await mkdir(join(directory, "Dir.JPG"));
      await writeFile(join(directory, "Real.JPG"), "x");
      const synced = new LibraryVault(directory, "ws-1", undefined, async () => new Set());
      expect(await synced.countMedia()).toBe(1);
    } finally {
      await rm(directory, { recursive: true, force: true });
      await rm(elsewhere, { recursive: true, force: true });
    }
  });

  it("reads the folder once for several outside files within a few seconds", async () => {
    const directory = await mkdtemp(join(tmpdir(), "kaipu-shared-names-"));
    try {
      await writeFile(join(directory, "A.JPG"), "x");
      await writeFile(join(directory, "B.JPG"), "x");
      const synced = new LibraryVault(directory, "ws-1", undefined, async () => new Set());
      expect(await synced.mediaFilePath("A")).toBe(join(directory, "A.JPG"));
      // A file that arrives now is not known until the short cache expires: no second readdir.
      await writeFile(join(directory, "C.JPG"), "x");
      expect(await synced.mediaFilePath("B")).toBe(join(directory, "B.JPG"));
      expect(await synced.mediaFilePath("C")).toBe(join(directory, "C.mp4"));
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
