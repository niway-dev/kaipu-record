import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { EnqueueUploadResult, TransferCommandResult } from "@shared/types/cloud-transfers";
import { META_DIR, LibraryVault } from "./library-vault";
import { resetTrashCloudStateForTest, VaultTrash } from "./vault-trash";
import { SweepService, type SweepServiceDeps, type SweepTransferBridge } from "./sweep-service";

const NOW = 1_700_000_000_000;
const WS = "ws-1";
const USER = "user-a";

class FakeTransfers implements SweepTransferBridge {
  readonly enqueued: Array<{ workspaceId: string; localId: string; assetId: string }> = [];
  readonly cancelled: string[] = [];
  readonly states = new Map<string, "queued" | "running" | "finished">();
  private seq = 0;

  async enqueueUpload(input: {
    workspaceId: string;
    localId: string;
    assetId: string;
  }): Promise<EnqueueUploadResult> {
    this.enqueued.push(input);
    const transferId = `00000000-0000-4000-8000-${String(++this.seq).padStart(12, "0")}`;
    this.states.set(transferId, "queued");
    return { ok: true, transferId };
  }

  async cancel(transferId: string): Promise<TransferCommandResult> {
    this.cancelled.push(transferId);
    const state = this.states.get(transferId);
    if (state === "finished") return { ok: false, reason: "not-found" };
    this.states.set(transferId, "finished");
    return { ok: true };
  }
}

interface Harness {
  root: string;
  dir: string;
  sweep: SweepService;
  transfers: FakeTransfers;
  deletes: Array<{ userId: string; assetId: string }>;
  inCloud: Set<string>;
  setActive(ws: string, dir: string): void;
  setAccount(userId: string | null): void;
  trash(): VaultTrash;
  seed(
    id: string,
    assetId: string,
    bytes?: string,
    sidecar?: Record<string, unknown>,
  ): Promise<void>;
  sidecar(id: string): Promise<Record<string, unknown>>;
}

async function setup(
  overrides: Partial<
    Pick<SweepServiceDeps, "vaultFor" | "trashFor" | "hashFile" | "hashLimit" | "isInCloud">
  > = {},
): Promise<Harness> {
  const root = await mkdtemp(join(tmpdir(), "kaipu-sweep-"));
  const dir = join(root, "vault");
  await mkdir(join(dir, META_DIR), { recursive: true });
  let active = { id: WS, path: dir };
  let account: { userId: string; token: string } | null = { userId: USER, token: "tok" };
  const inCloud = new Set<string>();
  const transfers = new FakeTransfers();
  const deletes: Array<{ userId: string; assetId: string }> = [];
  const makeTrash = () =>
    new VaultTrash(new LibraryVault(active.path, active.id), {
      workspaceId: active.id,
      deviceId: "device-test",
      now: () => NOW,
      cloudOwnerFor: (assetId) => {
        if (!account || account.userId !== USER || !inCloud.has(assetId)) return null;
        return account.userId;
      },
    });
  const sweep = new SweepService({
    active: () => active,
    vaultFor: (workspaceId, path) => new LibraryVault(path, workspaceId),
    trashFor: async () => makeTrash(),
    account: () => account,
    transfers,
    isInCloud: async (userId, assetId) => userId === USER && inCloud.has(assetId),
    deleteCloudCopy: async (userId, assetId) => {
      deletes.push({ userId, assetId });
      return "deleted";
    },
    now: () => NOW,
    log: () => {},
    ...overrides,
  });
  return {
    root,
    dir,
    sweep,
    transfers,
    deletes,
    inCloud,
    setActive(ws, nextDir) {
      active = { id: ws, path: nextDir };
    },
    setAccount(userId) {
      account = userId ? { userId, token: "tok" } : null;
    },
    trash: makeTrash,
    async seed(id, assetId, bytes = "media bytes", sidecar = {}) {
      await writeFile(join(dir, `${id}.mp4`), bytes);
      await writeFile(
        join(dir, META_DIR, `${id}.json`),
        JSON.stringify({
          sidecarVersion: 2,
          assetId,
          title: id,
          createdAt: NOW - 60 * 24 * 60 * 60 * 1000,
          ...sidecar,
        }),
      );
    },
    async sidecar(id) {
      return JSON.parse(await readFile(join(dir, META_DIR, `${id}.json`), "utf-8")) as Record<
        string,
        unknown
      >;
    },
  };
}

let roots: string[] = [];

afterEach(async () => {
  resetTrashCloudStateForTest();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function harness(overrides?: Parameters<typeof setup>[0]): Promise<Harness> {
  const h = await setup(overrides);
  roots.push(h.root);
  return h;
}

describe("SweepService — apply and undo", () => {
  beforeEach(() => resetTrashCloudStateForTest());

  it("applies with one failing item and never stops the batch", async () => {
    const h = await harness();
    await h.seed("Good", "asset-good");
    const result = await h.sweep.apply([
      { assetId: "missing-asset", action: "trash" },
      { assetId: "asset-good", action: "trash" },
    ]);
    expect(result.failed).toEqual([
      { assetId: "missing-asset", action: "trash", reason: "not-found" },
    ]);
    expect(result.applied).toEqual([
      { assetId: "asset-good", action: "trash", entryId: expect.any(String) },
    ]);
    expect((await h.trash().list()).map((entry) => entry.entryId)).toEqual([
      result.applied[0]!.entryId,
    ]);
  });

  it("undo restores previous favourite and kept-until values, not defaults", async () => {
    const h = await harness();
    await h.seed("Kept", "asset-kept", "kept", { sweepKeptUntil: 12345 });
    await h.seed("Absent", "asset-absent", "absent");
    await h.seed("ExplicitFalse", "asset-false", "false", { favorite: false });
    await h.seed("Trashed", "asset-trashed", "trash", {
      favorite: true,
      sweepKeptUntil: 777,
    });
    const result = await h.sweep.apply([
      { assetId: "asset-kept", action: "keep" },
      { assetId: "asset-absent", action: "cloud" },
      { assetId: "asset-false", action: "favoriteOnly" },
      { assetId: "asset-trashed", action: "trash" },
    ]);
    expect(result.failed).toEqual([]);
    expect((await h.sidecar("Kept")).sweepKeptUntil).toBe(NOW + 90 * 24 * 60 * 60 * 1000);
    expect((await h.sidecar("Absent")).favorite).toBe(true);
    expect((await h.sidecar("ExplicitFalse")).favorite).toBe(true);
    expect(await readFile(join(h.dir, "Kept.mp4"), "utf-8")).toBe("kept");

    const undone = await h.sweep.undo(result.batchId);
    expect(undone).toMatchObject({ ok: true, failed: [] });
    expect((await h.sidecar("Kept")).sweepKeptUntil).toBe(12345);
    expect(await h.sidecar("Absent")).not.toHaveProperty("favorite");
    expect((await h.sidecar("ExplicitFalse")).favorite).toBe(false);
    expect(await readFile(join(h.dir, "Trashed.mp4"), "utf-8")).toBe("trash");
    const restoredSidecar = await h.sidecar("Trashed");
    expect(restoredSidecar.favorite).toBe(true);
    expect(restoredSidecar.sweepKeptUntil).toBe(777);
  });

  it("undo with an upload queued, running and finished", async () => {
    const h = await harness();
    await h.seed("Queued", "asset-queued", "q");
    await h.seed("Running", "asset-running", "r");
    await h.seed("Finished", "asset-finished", "f");
    const result = await h.sweep.apply([
      { assetId: "asset-queued", action: "cloud" },
      { assetId: "asset-running", action: "cloud" },
      { assetId: "asset-finished", action: "cloud" },
    ]);
    expect(result.failed).toEqual([]);
    const queued = result.applied[0]!.transferId!;
    const running = result.applied[1]!.transferId!;
    const finished = result.applied[2]!.transferId!;
    h.transfers.states.set(running, "running");
    h.transfers.states.set(finished, "finished");
    h.sweep.noteUploadCompleted({
      userId: USER,
      transferId: finished,
      assetId: "asset-finished",
      workspaceId: WS,
    });

    const undone = await h.sweep.undo(result.batchId);
    expect(undone).toMatchObject({ ok: true, failed: [] });
    expect(h.transfers.cancelled).toEqual([queued, running]);
    expect(h.deletes).toEqual([{ userId: USER, assetId: "asset-finished" }]);
    for (const id of ["Queued", "Running", "Finished"]) {
      expect(await h.sidecar(id)).not.toHaveProperty("favorite");
    }
  });

  it("an older cloud copy survives undo", async () => {
    const h = await harness();
    await h.seed("Already", "asset-already", "old bytes");
    h.inCloud.add("asset-already");
    const result = await h.sweep.apply([{ assetId: "asset-already", action: "cloud" }]);
    expect(result.applied).toEqual([
      { assetId: "asset-already", action: "cloud", favoriteOnly: true },
    ]);
    expect(h.transfers.enqueued).toEqual([]);
    expect((await h.sidecar("Already")).favorite).toBe(true);

    const undone = await h.sweep.undo(result.batchId);
    expect(undone).toMatchObject({ ok: true, failed: [] });
    expect(h.deletes).toEqual([]);
    expect(await h.sidecar("Already")).not.toHaveProperty("favorite");
  });

  it("undo from another workspace or account is refused", async () => {
    const h = await harness();
    await h.seed("One", "asset-one");
    const result = await h.sweep.apply([{ assetId: "asset-one", action: "deleteNow" }]);
    const otherDir = join(h.root, "other");
    await mkdir(join(otherDir, META_DIR), { recursive: true });
    h.setActive("ws-2", otherDir);
    expect(await h.sweep.undo(result.batchId)).toEqual({
      ok: false,
      batchId: result.batchId,
      reason: "foreign-workspace",
    });
    h.setActive(WS, h.dir);
    h.setAccount("user-b");
    expect(await h.sweep.undo(result.batchId)).toEqual({
      ok: false,
      batchId: result.batchId,
      reason: "foreign-account",
    });
    h.setAccount(USER);
    expect(await h.sweep.undo(result.batchId)).toMatchObject({ ok: true, failed: [] });
    expect(await readFile(join(h.dir, "One.mp4"), "utf-8")).toBe("media bytes");
  });

  it("finalize purges only its batch's deferred Delete-now entries", async () => {
    const h = await harness();
    await h.seed("First", "asset-first", "first");
    await h.seed("Second", "asset-second", "second");
    const first = await h.sweep.apply([{ assetId: "asset-first", action: "deleteNow" }]);
    const second = await h.sweep.apply([{ assetId: "asset-second", action: "deleteNow" }]);
    const firstEntry = first.applied[0]!.entryId!;
    const secondEntry = second.applied[0]!.entryId!;

    expect(await h.sweep.finalize(first.batchId)).toEqual({ ok: true, purged: [firstEntry] });
    expect(await h.trash().restoreEntry(firstEntry)).toMatchObject({
      entryId: firstEntry,
      ok: false,
      reason: "not-found",
    });
    const restored = await h.trash().restoreEntry(secondEntry);
    expect(restored).toMatchObject({ entryId: secondEntry, ok: true });
    expect(await readFile(join(h.dir, "Second.mp4"), "utf-8")).toBe("second");
  });
});

describe("SweepService — abandoned deferred entries", () => {
  beforeEach(() => resetTrashCloudStateForTest());

  it("finalizes every deferred entry it abandons on window close, reload, workspace switch, account switch or a new sweep", async () => {
    const cases: Array<{ name: string; abandon: (h: Harness) => Promise<unknown> }> = [
      { name: "window close", abandon: (h) => h.sweep.abandonWindow(7) },
      { name: "renderer reload", abandon: (h) => h.sweep.abandonWindow(7) },
      { name: "workspace switch", abandon: (h) => h.sweep.abandonAll("workspace") },
      { name: "account switch", abandon: (h) => h.sweep.abandonAll("account") },
      { name: "new sweep", abandon: (h) => h.sweep.begin({ windowId: 7 }) },
    ];
    for (const testCase of cases) {
      const h = await harness();
      await h.seed("Item", "asset-item", `bytes-${testCase.name}`);
      const result = await h.sweep.apply([{ assetId: "asset-item", action: "deleteNow" }], {
        windowId: 7,
      });
      const entryId = result.applied[0]!.entryId!;
      await testCase.abandon(h);
      expect(
        await h.trash().restoreEntry(entryId),
        `${testCase.name} must not leave the deferred entry restorable`,
      ).toMatchObject({ ok: false, reason: "not-found" });
    }
  });

  it("a failed undo restore finalizes that deferred immediate-delete entry instead of abandoning it", async () => {
    const h = await harness();
    await h.seed("Keep", "asset-keep", "keep");
    const result = await h.sweep.apply([{ assetId: "asset-keep", action: "deleteNow" }]);
    const entryId = result.applied[0]!.entryId!;
    // Simulate a restore that cannot run: deleting the entry's media makes restore fail.
    const media = join(h.dir, META_DIR, "trash", entryId, "Keep.mp4");
    await rm(media);
    const undone = await h.sweep.undo(result.batchId);
    expect(undone.ok).toBe(true);
    if (undone.ok) {
      expect(undone.failed).toEqual([
        { assetId: "asset-keep", action: "deleteNow", reason: "not-found" },
      ]);
    }
    expect(await h.trash().restoreEntry(entryId)).toMatchObject({
      ok: false,
      reason: "not-found",
    });
  });
});

describe("SweepService — duplicate candidate hashing", () => {
  beforeEach(() => resetTrashCloudStateForTest());

  it("hashes only candidates, never an evicted file, and stops when cancelled", async () => {
    const h = await harness({
      vaultFor: (workspaceId, path) =>
        new LibraryVault(
          path,
          workspaceId,
          undefined,
          async (paths) => new Set(paths.filter((p) => p.endsWith("Evicted.mp4"))),
        ),
    });
    await h.seed("One", "asset-one", "same bytes");
    await h.seed("Two", "asset-two", "same bytes");
    await h.seed("Evicted", "asset-evicted", "same bytes");
    const old = new Date(NOW - 60 * 24 * 60 * 60 * 1000);
    for (const name of ["One.mp4", "Two.mp4", "Evicted.mp4"]) {
      await utimes(join(h.dir, name), old, old);
    }
    const result = await h.sweep.hashCandidates({
      sessionId: "s1",
      assetIds: ["asset-one", "asset-two", "asset-evicted"],
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.hashes.map((x) => x.assetId).sort()).toEqual(["asset-one", "asset-two"]);
      expect(result.hashes[0]!.sha256).toBe(result.hashes[1]!.sha256);
    }

    let release!: () => void;
    const started = new Promise<void>((resolve) => (release = resolve));
    const cancelling = await harness({
      hashFile: (_path, signal) =>
        new Promise((_resolve, reject) => {
          release();
          signal?.addEventListener(
            "abort",
            () => {
              const error = new Error("aborted");
              error.name = "AbortError";
              reject(error);
            },
            { once: true },
          );
        }),
    });
    await cancelling.seed("Slow", "asset-slow", "bytes");
    const pending = cancelling.sweep.hashCandidates({
      sessionId: "s2",
      assetIds: ["asset-slow"],
    });
    await started;
    cancelling.sweep.cancelHashes("s2");
    expect(await pending).toEqual({ ok: true, hashes: [], cancelled: true });
  });
});
