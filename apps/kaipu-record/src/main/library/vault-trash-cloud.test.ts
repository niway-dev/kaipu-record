import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { lstat, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TRASH_RETENTION_MS } from "@shared/types/library-trash";
import { TrashCloudDeleter } from "../cloud/trash-cloud-delete";
import { LibraryVault, META_DIR } from "./library-vault";
import { VaultTrash, type TrashDeps, type TrashManifest } from "./vault-trash";

const T0 = 1_700_000_000_000;
const DEVICE = "device-test";
const WS = "ws-test";
const USER_A = "user-a";
const USER_B = "user-b";
const ASSET = "asset-cloud";

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "kaipu-trash-cloud-"));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch {
    return false;
  }
}

async function seed(dir: string): Promise<{ vault: LibraryVault; id: string; assetId: string }> {
  const vault = new LibraryVault(dir, WS);
  await mkdir(join(dir, META_DIR), { recursive: true });
  await writeFile(join(dir, "Demo.mp4"), "media bytes");
  await writeFile(
    join(dir, META_DIR, "Demo.json"),
    JSON.stringify({
      sidecarVersion: 2,
      assetId: ASSET,
      title: "Demo take",
      createdAt: T0,
    }),
  );
  await writeFile(join(dir, META_DIR, "Demo.jpg"), "thumb");
  return { vault, id: "Demo", assetId: ASSET };
}

function trashFor(vault: LibraryVault, extra: Partial<TrashDeps> = {}): VaultTrash {
  return new VaultTrash(vault, {
    deviceId: DEVICE,
    workspaceId: WS,
    now: () => T0,
    cloudOwnerFor: () => USER_A,
    ...extra,
  });
}

async function manifestOf(dir: string, entryId: string): Promise<TrashManifest> {
  return JSON.parse(
    await readFile(join(dir, META_DIR, "trash", entryId, "manifest.json"), "utf-8"),
  ) as TrashManifest;
}

describe("VaultTrash — cloud copies", () => {
  it("records the cloud owner on trash, keeps the cloud copy and restores it untouched", async () => {
    const dir = join(root, "round-trip");
    const { vault, id, assetId } = await seed(dir);
    const cloudDelete = vi.fn(async () => "deleted" as const);
    const trash = trashFor(vault, { cloudDelete });

    const [outcome] = await trash.trashItems([{ id, assetId }]);
    expect(outcome).toMatchObject({ ok: true, entryId: expect.any(String) });
    const entryId = outcome!.entryId!;
    expect(cloudDelete).not.toHaveBeenCalled();
    const manifest = await manifestOf(dir, entryId);
    expect(manifest.cloud).toEqual({ userId: USER_A, deletePending: false });

    const listed = await trash.list();
    expect(listed[0]).toMatchObject({ entryId, hasCloudCopy: true });

    const [restored] = await trash.restoreEntries([entryId]);
    expect(restored).toMatchObject({ entryId, ok: true, id, assetId, renamed: false });
    expect(cloudDelete).not.toHaveBeenCalled();
    expect(await readFile(join(dir, "Demo.mp4"), "utf-8")).toBe("media bytes");
    expect(await exists(join(dir, META_DIR, "trash", entryId))).toBe(false);
  });

  it("purges after 30 days: files go first, then the server delete, then the manifest", async () => {
    const dir = join(root, "purge");
    const { vault, id, assetId } = await seed(dir);
    const events: string[] = [];
    const cloudDelete = vi.fn(async (userId: string, deletedAsset: string) => {
      events.push(`delete:${userId}:${deletedAsset}`);
      expect(userId).toBe(USER_A);
      expect(deletedAsset).toBe(assetId);
      expect(await exists(join(dir, "Demo.mp4"))).toBe(false);
      expect(await exists(join(dir, META_DIR, "Demo.json"))).toBe(false);
      expect(await exists(join(dir, META_DIR, "Demo.jpg"))).toBe(false);
      return "deleted" as const;
    });
    const trash = trashFor(vault, {
      cloudDelete,
      hooks: {
        after(step) {
          events.push(step);
        },
      },
    });
    const entryId = (await trash.trashItems([{ id, assetId }]))[0]!.entryId!;
    expect(await trash.purgeExpired(T0 + TRASH_RETENTION_MS - 1)).toEqual([]);
    expect(cloudDelete).not.toHaveBeenCalled();

    expect(await trash.purgeExpired(T0 + TRASH_RETENTION_MS)).toEqual([entryId]);
    expect(cloudDelete).toHaveBeenCalledTimes(1);
    expect(events.indexOf("manifest-delete-pending")).toBeLessThan(events.indexOf("cloud-deleted"));
    expect(await exists(join(dir, META_DIR, "trash", entryId))).toBe(false);
  });

  it("Delete now (deleteEntry and empty) removes files then the cloud copy", async () => {
    const dir = join(root, "delete-now");
    const { vault, id, assetId } = await seed(dir);
    const cloudDelete = vi.fn(async () => "deleted" as const);
    const trash = trashFor(vault, { cloudDelete });
    const entryId = (await trash.trashItems([{ id, assetId }]))[0]!.entryId!;

    expect(await trash.deleteEntry(entryId)).toEqual({ ok: true });
    expect(cloudDelete).toHaveBeenCalledWith(USER_A, assetId);
    expect(await exists(join(dir, META_DIR, "trash", entryId))).toBe(false);

    const second = await seed(join(root, "empty"));
    const emptyVault = second.vault;
    const emptyTrash = trashFor(emptyVault, { cloudDelete });
    const entry2 = (await emptyTrash.trashItems([{ id: "Demo", assetId: ASSET }]))[0]!.entryId!;
    expect(await emptyTrash.empty()).toEqual({ deleted: 1, skipped: 0 });
    expect(cloudDelete).toHaveBeenCalledTimes(2);
    expect(await exists(join(join(root, "empty"), META_DIR, "trash", entry2))).toBe(false);
  });

  it("Delete now (immediate-delete) removes files then the cloud copy", async () => {
    const dir = join(root, "immediate");
    const { vault, id, assetId } = await seed(dir);
    const order: string[] = [];
    const cloudDelete = vi.fn(async () => {
      order.push("cloud");
      expect(await exists(join(dir, "Demo.mp4"))).toBe(false);
      return "deleted" as const;
    });
    const trash = trashFor(vault, { cloudDelete });
    const [outcome] = await trash.trashItems([{ id, assetId }], "immediate-delete");
    expect(outcome).toMatchObject({ ok: true });
    expect(cloudDelete).toHaveBeenCalledTimes(1);
    expect(order).toEqual(["cloud"]);
    expect(await exists(join(dir, "Demo.mp4"))).toBe(false);
    expect(await trash.list()).toEqual([]);
  });

  it("offline purge keeps a deletePending manifest and retries it on the next start", async () => {
    const dir = join(root, "offline");
    const { vault, id, assetId } = await seed(dir);
    const offlineDelete = vi.fn(async () => "retry" as const);
    const offline = trashFor(vault, { cloudDelete: offlineDelete });
    const entryId = (await offline.trashItems([{ id, assetId }]))[0]!.entryId!;

    expect(await offline.purgeExpired(T0 + TRASH_RETENTION_MS)).toEqual([]);
    expect(await exists(join(dir, "Demo.mp4"))).toBe(false);
    const pending = await manifestOf(dir, entryId);
    expect(pending.cloud).toEqual({ userId: USER_A, deletePending: true });
    expect(await offline.list()).toEqual([]);
    expect(await offline.pendingCloudDeleteCount()).toBe(1);

    const onlineDelete = vi.fn(async () => "deleted" as const);
    const restarted = trashFor(new LibraryVault(dir, WS), { cloudDelete: onlineDelete });
    expect(await restarted.pendingCloudDeleteCount()).toBe(1);
    expect(await restarted.retryPendingCloudDeletes()).toEqual({
      removed: [entryId],
      pending: 0,
    });
    expect(onlineDelete).toHaveBeenCalledWith(USER_A, assetId);
    expect(await exists(join(dir, META_DIR, "trash", entryId))).toBe(false);
  });

  it("restart with deletePending finishes after a crash between server delete and manifest removal", async () => {
    const dir = join(root, "crash-after-cloud");
    const { vault, id, assetId } = await seed(dir);
    const cloudDelete = vi.fn(async () => "deleted" as const);
    const crashing = trashFor(vault, {
      cloudDelete,
      hooks: {
        after(step) {
          if (step === "cloud-deleted") throw new Error("simulated crash");
        },
      },
    });
    const entryId = (await crashing.trashItems([{ id, assetId }]))[0]!.entryId!;
    expect(await crashing.purgeExpired(T0 + TRASH_RETENTION_MS)).toEqual([]);
    expect(cloudDelete).toHaveBeenCalledTimes(1);
    const manifest = await manifestOf(dir, entryId);
    expect(manifest.cloud?.deletePending).toBe(true);

    const restartedDelete = vi.fn(async () => "deleted" as const);
    const restarted = trashFor(new LibraryVault(dir, WS), { cloudDelete: restartedDelete });
    expect(await restarted.purgeExpired(T0 + TRASH_RETENTION_MS)).toEqual([entryId]);
    expect(restartedDelete).toHaveBeenCalledWith(USER_A, assetId);
    expect(await exists(join(dir, META_DIR, "trash", entryId))).toBe(false);
  });

  it("a not-found server answer counts as success", async () => {
    const dir = join(root, "not-found");
    const { vault, id, assetId } = await seed(dir);
    const deleter = new TrashCloudDeleter({
      account: () => ({ userId: USER_A, token: "tok-a" }),
      deleteCloudCopy: async () => {
        throw { kind: "not-available" };
      },
    });
    const trash = trashFor(vault, {
      cloudDelete: (userId, deletedAsset) => deleter.delete(userId, deletedAsset),
    });
    const entryId = (await trash.trashItems([{ id, assetId }]))[0]!.entryId!;
    expect(await trash.deleteEntry(entryId)).toEqual({ ok: true });
    expect(await exists(join(dir, META_DIR, "trash", entryId))).toBe(false);
  });

  it("another account or signed out waits without any server call; the right account finishes it", async () => {
    const dir = join(root, "wrong-account");
    const { vault, id, assetId } = await seed(dir);
    let account: { userId: string; token: string } | null = {
      userId: USER_A,
      token: "tok-a",
    };
    const deleteCloudCopy = vi.fn(async () => ({ deleted: true }));
    const deleter = new TrashCloudDeleter({
      account: () => account,
      deleteCloudCopy,
    });
    const trash = trashFor(vault, {
      cloudDelete: (userId, deletedAsset) => deleter.delete(userId, deletedAsset),
    });
    const entryId = (await trash.trashItems([{ id, assetId }]))[0]!.entryId!;

    account = { userId: USER_B, token: "tok-b" };
    expect(await trash.purgeExpired(T0 + TRASH_RETENTION_MS)).toEqual([]);
    expect(deleteCloudCopy).not.toHaveBeenCalled();
    expect((await manifestOf(dir, entryId)).cloud?.deletePending).toBe(true);
    expect(await trash.list()).toEqual([]);

    account = null;
    expect(await trash.retryPendingCloudDeletes()).toEqual({ removed: [], pending: 1 });
    expect(deleteCloudCopy).not.toHaveBeenCalled();

    account = { userId: USER_A, token: "tok-a" };
    expect(await trash.retryPendingCloudDeletes()).toEqual({
      removed: [entryId],
      pending: 0,
    });
    expect(deleteCloudCopy).toHaveBeenCalledTimes(1);
    expect(deleteCloudCopy).toHaveBeenCalledWith("tok-a", assetId);
  });

  it("an account switch during a delete never runs the request under the new account", async () => {
    let account: { userId: string; token: string } | null = {
      userId: USER_A,
      token: "tok-a",
    };
    let release!: (value: { deleted: boolean }) => void;
    const deleteCloudCopy = vi.fn(
      () =>
        new Promise<{ deleted: boolean }>((resolve) => {
          release = resolve;
        }),
    );
    const deleter = new TrashCloudDeleter({ account: () => account, deleteCloudCopy });
    const pending = deleter.delete(USER_A, ASSET);
    await Promise.resolve();
    expect(deleteCloudCopy).toHaveBeenCalledWith("tok-a", ASSET);
    account = { userId: USER_B, token: "tok-b" };
    release({ deleted: true });
    await expect(pending).resolves.toBe("deleted");
    expect(deleteCloudCopy).toHaveBeenCalledTimes(1);
    await expect(deleter.delete(USER_A, ASSET)).resolves.toBe("wait");
    expect(deleteCloudCopy).toHaveBeenCalledTimes(1);
  });

  it("undo before finalize makes no server call; finalize deletes the cloud copy", async () => {
    const dir = join(root, "defer-finalize");
    const { vault, id, assetId } = await seed(dir);
    const cloudDelete = vi.fn(async () => "deleted" as const);
    const trash = trashFor(vault, { cloudDelete });

    const [outcome] = await trash.trashItems([{ id, assetId }], "immediate-delete", {
      deferFinalize: true,
    });
    expect(outcome).toMatchObject({ ok: true, entryId: expect.any(String) });
    expect(cloudDelete).not.toHaveBeenCalled();
    expect(await exists(join(dir, "Demo.mp4"))).toBe(false);
    expect(
      await readFile(join(dir, META_DIR, "trash", outcome!.entryId!, "Demo.mp4"), "utf-8"),
    ).toBe("media bytes");
    // Not listed, but restorable by the batch that owns the entry id.
    expect(await trash.list()).toEqual([]);
    const [restored] = await trash.restoreEntries([outcome!.entryId!]);
    expect(restored).toMatchObject({ ok: true, id, assetId });
    expect(await readFile(join(dir, "Demo.mp4"), "utf-8")).toBe("media bytes");
    expect(cloudDelete).not.toHaveBeenCalled();

    const second = await trash.trashItems([{ id, assetId }], "immediate-delete", {
      deferFinalize: true,
    });
    expect(cloudDelete).not.toHaveBeenCalled();
    expect(await trash.purgeImmediateDeletes()).toEqual([second[0]!.entryId!]);
    expect(cloudDelete).toHaveBeenCalledTimes(1);
    expect(cloudDelete).toHaveBeenCalledWith(USER_A, assetId);
  });

  it("restore wins a purge race and no cloud delete happens", async () => {
    const dir = join(root, "race-restore");
    const { vault, id, assetId } = await seed(dir);
    const cloudDelete = vi.fn(async () => "deleted" as const);
    const entryId = (await trashFor(vault, { cloudDelete }).trashItems([{ id, assetId }]))[0]!
      .entryId!;
    let release!: () => void;
    let reached!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const atRestore = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const restoring = trashFor(vault, {
      cloudDelete,
      hooks: {
        async after(step) {
          if (step !== "manifest-restoring") return;
          reached();
          await gate;
        },
      },
    });
    const restorePromise = restoring.restoreEntries([entryId]);
    await atRestore;
    const purgePromise = trashFor(vault, { cloudDelete }).purgeExpired(T0 + TRASH_RETENTION_MS);
    release();
    const [restored] = await restorePromise;
    expect(restored).toMatchObject({ ok: true, entryId });
    expect(await purgePromise).toEqual([]);
    expect(cloudDelete).not.toHaveBeenCalled();
    expect(await exists(join(dir, "Demo.mp4"))).toBe(true);
  });

  it("purge wins a restore race and restore refuses a deletePending entry", async () => {
    const dir = join(root, "race-purge");
    const { vault, id, assetId } = await seed(dir);
    const cloudDelete = vi.fn(async () => "deleted" as const);
    const entryId = (await trashFor(vault, { cloudDelete }).trashItems([{ id, assetId }]))[0]!
      .entryId!;
    let release!: () => void;
    let reached!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const atDelete = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const purging = trashFor(vault, {
      cloudDelete,
      hooks: {
        async after(step) {
          if (step !== "manifest-delete-pending") return;
          reached();
          await gate;
        },
      },
    });
    const purgePromise = purging.purgeExpired(T0 + TRASH_RETENTION_MS);
    await atDelete;
    const restorePromise = trashFor(vault, { cloudDelete }).restoreEntries([entryId]);
    release();
    expect(await purgePromise).toEqual([entryId]);
    expect(await restorePromise).toEqual([{ entryId, ok: false, reason: "not-found" }]);
    expect(cloudDelete).toHaveBeenCalledTimes(1);
    expect(await exists(join(dir, "Demo.mp4"))).toBe(false);
  });

  it("cancels a running upload first; a failed cancel skips with uploading", async () => {
    const dir = join(root, "uploading");
    const { vault, id, assetId } = await seed(dir);
    let uploading = true;
    const cancelUpload = vi.fn(async () => {
      uploading = false;
      return true;
    });
    const trash = trashFor(vault, {
      cloudOwnerFor: () => USER_A,
      isUploading: () => uploading,
      cancelUpload,
    });
    const [outcome] = await trash.trashItems([{ id, assetId }]);
    expect(outcome).toMatchObject({ ok: true });
    expect(cancelUpload).toHaveBeenCalledWith(id, assetId);
    expect(await exists(join(dir, "Demo.mp4"))).toBe(false);

    const dir2 = join(root, "uploading-fails");
    const second = await seed(dir2);
    let stillUploading = true;
    const failed = trashFor(second.vault, {
      isUploading: () => stillUploading,
      cancelUpload: async () => false,
    });
    const [skipped] = await failed.trashItems([{ id: second.id, assetId: second.assetId }]);
    expect(skipped).toEqual({
      id: second.id,
      assetId: second.assetId,
      ok: false,
      reason: "uploading",
    });
    expect(await exists(join(dir2, "Demo.mp4"))).toBe(true);
    stillUploading = false;
  });

  it("a manifest whose cloud field is malformed is never purged", async () => {
    const dir = join(root, "bad-cloud");
    const vault = new LibraryVault(dir, WS);
    const trashDir = join(dir, META_DIR, "trash");
    const entryId = "11111111-1111-4111-8111-111111111111";
    await mkdir(join(trashDir, entryId), { recursive: true });
    await writeFile(
      join(trashDir, entryId, "manifest.json"),
      JSON.stringify({
        version: 1,
        state: "trashed",
        kind: "trash",
        deviceId: DEVICE,
        assetId: ASSET,
        originalId: "Demo",
        originalPaths: ["Demo.mp4"],
        trashedAt: T0,
        bytes: 1,
        title: "Demo",
        mediaKind: "recording",
        cloud: { userId: USER_A },
      }),
    );
    const cloudDelete = vi.fn(async () => "deleted" as const);
    const trash = trashFor(vault, { cloudDelete });
    expect(await trash.list()).toEqual([]);
    expect(await trash.purgeExpired(T0 + TRASH_RETENTION_MS)).toEqual([]);
    expect(await readdir(trashDir)).toEqual([entryId]);
    expect(cloudDelete).not.toHaveBeenCalled();
  });
});
