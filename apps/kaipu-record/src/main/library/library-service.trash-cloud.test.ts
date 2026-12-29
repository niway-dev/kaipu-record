import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CloudCatalogEntry } from "@shared/types/library-item";
import { TRASH_RETENTION_MS } from "@shared/types/library-trash";
import { CatalogCache } from "../cloud/catalog-cache";
import { LibraryService } from "./library-service";
import { LibraryVault, META_DIR } from "./library-vault";
import { VaultTrash, hiddenTrashAssetIds, hiddenTrashAssetIdsIn } from "./vault-trash";

const T0 = 1_700_000_000_000;
const USER = "user-a";
const ASSET = "11111111-1111-4111-8111-111111111111";

let root: string;
let vaultDir: string;
let cache: CatalogCache;

const entry: CloudCatalogEntry = {
  assetId: ASSET,
  kind: "recording",
  title: "Demo take",
  revisionId: "rev-1",
  contentType: "video/mp4",
  sizeBytes: 11,
  contentSha256: "hash",
  durationSeconds: 2,
  hasThumbnail: true,
  derivedFromAssetId: null,
  autoUploadExcluded: false,
  createdAt: T0,
  lastVerifiedAt: T0,
  lastSeenLocalId: null,
};

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "kaipu-trash-hide-"));
  vaultDir = join(root, "vault");
  await mkdir(join(vaultDir, META_DIR), { recursive: true });
  await writeFile(join(vaultDir, "Demo.mp4"), "media bytes");
  await writeFile(
    join(vaultDir, META_DIR, "Demo.json"),
    JSON.stringify({
      sidecarVersion: 2,
      assetId: ASSET,
      title: "Demo take",
      createdAt: T0,
    }),
  );
  await writeFile(join(vaultDir, META_DIR, "Demo.jpg"), "thumb");
  cache = new CatalogCache(join(root, "user-data"));
  await cache.write(USER, [entry]);
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function service(): LibraryService {
  return new LibraryService({
    vault: () => new LibraryVault(vaultDir, "ws"),
    vaultDir: () => vaultDir,
    cache,
    account: () => ({ userId: USER, token: "tok" }),
    fetchCatalog: async () => [entry],
    trashedAssetIds: async () => hiddenTrashAssetIds(new LibraryVault(vaultDir, "ws")),
  });
}

function trash(cloudDelete?: (userId: string, assetId: string) => Promise<"deleted">) {
  return new VaultTrash(new LibraryVault(vaultDir, "ws"), {
    workspaceId: "ws",
    deviceId: "device",
    now: () => T0,
    cloudOwnerFor: async () => USER,
    ...(cloudDelete ? { cloudDelete } : {}),
  });
}

describe("LibraryService — cloud copies hidden in Trash", () => {
  it("hides the cloud entry while trashed and brings it back after restore", async () => {
    const svc = service();
    expect((await svc.list()).items).toMatchObject([
      { assetId: ASSET, availability: "local-and-cloud" },
    ]);

    const [outcome] = await trash().trashItems([{ id: "Demo", assetId: ASSET }]);
    expect(outcome?.ok).toBe(true);
    const writeSpy = vi.spyOn(cache, "write");
    expect((await svc.list()).items).toEqual([]);
    expect((await svc.list()).items).toEqual([]);
    expect(writeSpy).not.toHaveBeenCalled();
    expect((await cache.read(USER))?.map((item) => item.assetId)).toEqual([ASSET]);

    const [restored] = await trash().restoreEntries([outcome!.entryId!]);
    expect(restored?.ok).toBe(true);
    const after = await svc.list();
    expect(after.items).toMatchObject([
      { assetId: ASSET, availability: "local-and-cloud", local: { id: "Demo" } },
    ]);
  });

  it("bounds the Trash scan and keeps the last known hidden ids on timeout", async () => {
    const viewerDir = join(root, "bounded-viewer");
    await mkdir(join(viewerDir, META_DIR), { recursive: true });
    let hang = false;
    const service = new LibraryService({
      vault: () => new LibraryVault(viewerDir, "viewer"),
      vaultDir: () => viewerDir,
      cache,
      account: () => ({ userId: USER, token: "tok" }),
      fetchCatalog: async () => [entry],
      trashedAssetIdsTimeoutMs: 20,
      trashedAssetIds: async () => {
        if (hang) return new Promise<ReadonlySet<string>>(() => {});
        return new Set([ASSET]);
      },
    });
    expect((await service.list()).items).toEqual([]);
    hang = true;
    const started = Date.now();
    expect((await service.list()).items).toEqual([]);
    expect(Date.now() - started).toBeLessThan(500);
  });

  it("hides an item trashed in another workspace's Trash", async () => {
    const otherDir = join(root, "other-vault");
    await mkdir(join(otherDir, META_DIR), { recursive: true });
    await writeFile(join(otherDir, "Demo.mp4"), "media bytes");
    await writeFile(
      join(otherDir, META_DIR, "Demo.json"),
      JSON.stringify({ sidecarVersion: 2, assetId: ASSET, title: "Demo take", createdAt: T0 }),
    );
    const otherTrash = new VaultTrash(new LibraryVault(otherDir, "other-ws"), {
      workspaceId: "other-ws",
      deviceId: "device",
      now: () => T0,
    });
    await otherTrash.trashItems([{ id: "Demo", assetId: ASSET }]);
    const viewerDir = join(root, "viewer-vault");
    await mkdir(join(viewerDir, META_DIR), { recursive: true });
    const list = new LibraryService({
      vault: () => new LibraryVault(viewerDir, "viewer"),
      vaultDir: () => viewerDir,
      cache,
      account: () => ({ userId: USER, token: "tok" }),
      fetchCatalog: async () => [entry],
      trashedAssetIds: async () =>
        hiddenTrashAssetIdsIn([
          new LibraryVault(viewerDir, "viewer"),
          new LibraryVault(otherDir, "other-ws"),
        ]),
    });
    expect((await list.list()).items).toEqual([]);
  });

  it("stays gone after a purge removes the cloud copy from the cache", async () => {
    const [outcome] = await trash().trashItems([{ id: "Demo", assetId: ASSET }]);
    expect(outcome?.ok).toBe(true);
    const purge = trash(async (userId, assetId) => {
      await cache.removeEntry(userId, assetId);
      return "deleted";
    });
    expect(await purge.purgeExpired(T0 + TRASH_RETENTION_MS)).toEqual([outcome!.entryId!]);
    expect(await cache.read(USER)).toEqual([]);
    expect((await service().list()).items).toEqual([]);
  });
});
