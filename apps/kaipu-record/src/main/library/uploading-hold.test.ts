import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isItemUploading, setUploadHoldSource } from "../cloud/transfers/holds";
import { LibraryVault } from "./library-vault";
import { VaultTrash } from "./vault-trash";
import { moveItem } from "../workspaces/move-item";

let root: string;

async function seed(dir: string, id = "Demo", assetId = "asset-1") {
  await mkdir(join(dir, ".kaipu"), { recursive: true });
  await writeFile(join(dir, `${id}.mp4`), "video bytes");
  await writeFile(
    join(dir, ".kaipu", `${id}.json`),
    JSON.stringify({ sidecarVersion: 2, assetId, title: "Demo take" }),
  );
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "kaipu-uploading-hold-"));
});
afterEach(async () => {
  setUploadHoldSource(null);
  await rm(root, { recursive: true, force: true });
});

describe("an upload holds the item", () => {
  it("Trash skips with the clear `uploading` reason and leaves the item live", async () => {
    const dir = join(root, "vault");
    await seed(dir);
    const vault = new LibraryVault(dir, "ws1");
    const trash = new VaultTrash(vault, {
      workspaceId: "ws1",
      deviceId: "d1",
      isUploading: () => true,
    });
    await expect(trash.trashItems([{ id: "Demo", assetId: "asset-1" }])).resolves.toEqual([
      { id: "Demo", assetId: "asset-1", ok: false, reason: "uploading" },
    ]);
    expect(await exists(join(dir, "Demo.mp4"))).toBe(true);

    const free = new VaultTrash(vault, {
      workspaceId: "ws1",
      deviceId: "d1",
      isUploading: () => false,
    });
    await expect(free.trashItems([{ id: "Demo", assetId: "asset-1" }])).resolves.toEqual([
      expect.objectContaining({ ok: true }),
    ]);
  });

  it("rename keeps the old file name with reason `uploading` but saves the title", async () => {
    const dir = join(root, "vault");
    await seed(dir);
    const vault = new LibraryVault(dir, "ws1");
    const result = await vault.renameItem({ id: "Demo", assetId: "asset-1" }, "Renamed", {
      isUploading: () => true,
    });
    expect(result).toMatchObject({ file: "kept-old-name", reason: "uploading" });
    expect(result.recording.title).toBe("Renamed");
    expect(result.recording.id).toBe("Demo");
    expect(await exists(join(dir, "Demo.mp4"))).toBe(true);
    expect(await exists(join(dir, "Renamed.mp4"))).toBe(false);
  });

  it("move refuses with `uploading`, touches neither workspace and writes no journal", async () => {
    const src = join(root, "src");
    const dst = join(root, "dst");
    await seed(src);
    await mkdir(dst, { recursive: true });
    const outcome = await moveItem(
      {
        source: { workspaceId: "ws-src", directory: src },
        target: { workspaceId: "ws-dst", directory: dst },
        id: "Demo",
        expectedAssetId: "asset-1",
      },
      {
        journalDir: join(root, "moves"),
        deviceId: () => "d1",
        isUploading: (workspaceId, id, assetId) =>
          workspaceId === "ws-src" && id === "Demo" && assetId === "asset-1",
      },
    );
    expect(outcome).toEqual({ ok: false, id: "Demo", reason: "uploading" });
    expect(await exists(join(src, "Demo.mp4"))).toBe(true);
    expect(await exists(join(dst, "Demo.mp4"))).toBe(false);
    expect(await exists(join(root, "moves"))).toBe(false);
  });

  it("the holds registry feeds the item hold predicate installed by main", () => {
    expect(isItemUploading("ws1", "Demo", "asset-1")).toBe(false);
    setUploadHoldSource({
      isUploading: (workspaceId, id, assetId) =>
        workspaceId === "ws1" && id === "Demo" && assetId === "asset-1",
    });
    expect(isItemUploading("ws1", "Demo", "asset-1")).toBe(true);
    expect(isItemUploading("ws2", "Demo", "asset-1")).toBe(false);
  });

  it("the Trash manifest never moves a held item (title/file untouched)", async () => {
    const dir = join(root, "vault");
    await seed(dir);
    const before = await readFile(join(dir, "Demo.mp4"), "utf-8");
    const vault = new LibraryVault(dir, "ws1");
    const trash = new VaultTrash(vault, {
      workspaceId: "ws1",
      deviceId: "d1",
      isUploading: () => true,
    });
    await trash.trashItems([{ id: "Demo", assetId: "asset-1" }]);
    expect(await readFile(join(dir, "Demo.mp4"), "utf-8")).toBe(before);
    expect(await exists(join(dir, ".kaipu", "trash"))).toBe(false);
  });
});
