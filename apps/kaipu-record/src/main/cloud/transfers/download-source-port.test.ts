import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CloudCatalogEntry } from "@shared/types/library-item";
import { TRASH_RETENTION_MS } from "@shared/types/library-trash";
import { LibraryVault, META_DIR } from "../../library/library-vault";
import { VaultTrash } from "../../library/vault-trash";
import { createDownloadSourcePort } from "./download-source-port";
import { downloadPartPath } from "./download-runner";

const ASSET = "11111111-1111-4111-8111-111111111111";
let root: string;
let vaultDir: string;

const entry: CloudCatalogEntry = {
  assetId: ASSET,
  kind: "recording",
  title: "Cloud clip",
  revisionId: "rev-1",
  contentType: "video/mp4",
  sizeBytes: 10,
  contentSha256: "hash",
  durationSeconds: 1,
  hasThumbnail: false,
  derivedFromAssetId: null,
  autoUploadExcluded: false,
  createdAt: 1,
  lastVerifiedAt: 1,
  lastSeenLocalId: null,
};

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "kaipu-download-source-"));
  vaultDir = join(root, "vault");
  await mkdir(join(vaultDir, META_DIR), { recursive: true });
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function port(catalog: CloudCatalogEntry[] | null, available = true) {
  return createDownloadSourcePort({
    resolveVault: async () =>
      available ? { kind: "ok", vault: new LibraryVault(vaultDir, "ws") } : { kind: "unavailable" },
    catalog: () => ({ read: async () => catalog }),
  });
}

async function seedLocal(): Promise<void> {
  await writeFile(join(vaultDir, "Demo.mp4"), "media bytes");
  await writeFile(
    join(vaultDir, META_DIR, "Demo.json"),
    JSON.stringify({ sidecarVersion: 2, assetId: ASSET, title: "Demo" }),
  );
}

describe("createDownloadSourcePort", () => {
  it("reports cloud, local, trashed and unavailable", async () => {
    expect(await port([entry]).location("ws", ASSET)).toEqual({ kind: "cloud" });
    expect(await port([entry], false).location("ws", ASSET)).toEqual({ kind: "no-vault" });
    await seedLocal();
    expect(await port([entry]).location("ws", ASSET)).toEqual({ kind: "local" });
    const trash = new VaultTrash(new LibraryVault(vaultDir, "ws"), {
      workspaceId: "ws",
      deviceId: "device",
      now: () => 1,
    });
    const entryId = (await trash.trashItems([{ id: "Demo", assetId: ASSET }]))[0]!.entryId!;
    expect(await port([entry]).location("ws", ASSET)).toEqual({
      kind: "trashed",
      entryId,
      restorable: true,
    });
    expect(await port([entry]).resolve("ws", "u1", ASSET)).toEqual({
      kind: "in-trash",
      entryId,
      restorable: true,
    });
  });

  it("still refuses a Trash entry whose cloud delete is pending, without offering Restore", async () => {
    await seedLocal();
    const trash = new VaultTrash(new LibraryVault(vaultDir, "ws"), {
      workspaceId: "ws",
      deviceId: "device",
      now: () => 1,
      cloudOwnerFor: () => "u1",
      cloudDelete: async () => "retry",
    });
    const entryId = (await trash.trashItems([{ id: "Demo", assetId: ASSET }]))[0]!.entryId!;
    expect(await trash.purgeExpired(1 + TRASH_RETENTION_MS)).toEqual([]);
    expect(await port([entry]).location("ws", ASSET)).toEqual({
      kind: "trashed",
      entryId,
      restorable: false,
    });
    expect(await port([entry]).resolve("ws", "u1", ASSET)).toEqual({
      kind: "in-trash",
      entryId,
      restorable: false,
    });
  });

  it("resolves cloud-only items, refuses already-local and not-in-cloud, and clears stale parts", async () => {
    expect(await port(null).resolve("ws", "u1", ASSET)).toMatchObject({ kind: "not-in-cloud" });
    expect(await port([entry], false).resolve("ws", "u1", ASSET)).toEqual({
      kind: "vault-unavailable",
    });
    const resolved = await port([entry]).resolve("ws", "u1", ASSET);
    expect(resolved).toMatchObject({ kind: "ok", asset: { assetId: ASSET } });
    await seedLocal();
    expect(await port([entry]).resolve("ws", "u1", ASSET)).toEqual({ kind: "already-local" });
    const vault = new LibraryVault(vaultDir, "ws");
    const part = downloadPartPath(vault, "transfer-1");
    await mkdir(join(vaultDir, META_DIR, "tmp"), { recursive: true });
    await writeFile(part, "partial");
    await port([entry]).cleanupPart("ws", "transfer-1");
    await expect(readFile(part)).rejects.toMatchObject({ code: "ENOENT" });
  });
});
