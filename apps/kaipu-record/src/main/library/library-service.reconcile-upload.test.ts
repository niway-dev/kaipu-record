import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CatalogCache } from "../cloud/catalog-cache";
import { LibraryService } from "./library-service";
import { LibraryVault } from "./library-vault";

describe("LibraryService reconcileFix upload hold", () => {
  let dir: string;
  let userData: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "kaipu-reconcile-upload-"));
    userData = await mkdtemp(join(tmpdir(), "kaipu-reconcile-data-"));
    await mkdir(join(dir, ".kaipu"), { recursive: true });
    await writeFile(join(dir, "old.mp4"), "v");
    await writeFile(
      join(dir, ".kaipu", "old.json"),
      JSON.stringify({ sidecarVersion: 2, assetId: "u1", title: "New" }),
    );
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
    await rm(userData, { recursive: true, force: true });
  });

  it("passes isUploading to Fix all so an uploading file keeps its name", async () => {
    const service = new LibraryService({
      vault: () => new LibraryVault(dir),
      vaultDir: () => dir,
      cache: new CatalogCache(userData),
      account: () => null,
      fetchCatalog: async () => [],
    });
    const result = await service.reconcileFix({
      isUploading: (_id, assetId) => assetId === "u1",
    });
    expect(result).toMatchObject({
      status: "done",
      report: { fixed: 0, kept: [{ path: "old.mp4", reason: "uploading" }] },
    });
    expect(await readdir(dir)).toContain("old.mp4");
  });
});
