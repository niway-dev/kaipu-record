import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LibraryVault } from "./library-vault";
import { resolveDownloadFile } from "./download-file";

describe("resolveDownloadFile", () => {
  let dir: string;
  let outside: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "kaipu-dl-"));
    outside = await mkdtemp(join(tmpdir(), "kaipu-dl-outside-"));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  });
  const vault = () => new LibraryVault(dir, "ws-1", undefined, async () => new Set());

  it("resolves an outside file by stem and an item by id", async () => {
    await writeFile(join(dir, "Photo.JPG"), "x");
    await writeFile(join(dir, "rec.mp4"), "x");
    expect(await resolveDownloadFile(vault(), dir, "Photo")).toBe(join(dir, "Photo.JPG"));
    expect(await resolveDownloadFile(vault(), dir, "rec")).toBe(join(dir, "rec.mp4"));
  });

  it("refuses a missing file, a directory and a symlink", async () => {
    await mkdir(join(dir, "folder.mp4"));
    await writeFile(join(outside, "target"), "x");
    await symlink(join(outside, "target"), join(dir, "link.mp4"));
    expect(await resolveDownloadFile(vault(), dir, "nothing")).toBeNull();
    expect(await resolveDownloadFile(vault(), dir, "folder")).toBeNull();
    expect(await resolveDownloadFile(vault(), dir, "link")).toBeNull();
  });
});
