import { afterEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CreateUploadIntent } from "@kaipu/domain/schemas";
import type { StorageUsage } from "@shared/types/cloud-storage";
import type { CloudCatalogEntry } from "@shared/types/library-item";
import type { DownloadUrlResult, UploadIntentResult, UploadTicket } from "./cloud-assets-client";
import { createDownloadSourcePort } from "./download-source-port";
import type { DownloadRunnerFs, DownloadSourcePort } from "./download-runner";
import { LibraryVault } from "../../library/library-vault";
import { withItemLock } from "../../library/item-lock";
import { countQueuedUploads } from "../../servers/profiles";
import { TransferStore } from "./transfer-store";
import type { PersistedTransfer } from "./transfer-queue";
import {
  CloudTransferService,
  type CloudAssetsPort,
  type CloudTransferServiceDeps,
  type EnqueueInspection,
  type TransferSourcePort,
} from "./transfer-service";
import type { UploadRunnerFs, UploadSource, UploadSourceResolution } from "./upload-runner";

const WS = "ws1";
const ASSET_A = "11111111-1111-4111-8111-111111111111";
const ASSET_B = "22222222-2222-4222-8222-222222222222";
const ASSET_C = "33333333-3333-4333-8333-333333333333";
const REVISION = "rev-1";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function waitUntil(condition: () => boolean | Promise<boolean>, timeoutMs = 2_000) {
  const start = Date.now();
  for (;;) {
    if (await condition()) return;
    if (Date.now() - start > timeoutMs) throw new Error("waitUntil timed out");
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
}

const usage = (overrides: Partial<StorageUsage> = {}): StorageUsage => ({
  capacityBytes: 1_000_000_000,
  usedBytes: 0,
  reservedBytes: 0,
  availableBytes: 1_000_000_000,
  pendingUploads: 0,
  uploadsEnabled: true,
  cloudUploads: true,
  ...overrides,
});

function ticketFor(input: CreateUploadIntent, n = 1): UploadTicket {
  return {
    url: `https://upload.test/main-${n}`,
    headers: {
      "content-type": input.contentType,
      "content-length": String(input.sizeBytes),
      "if-none-match": "*",
      "x-amz-checksum-sha256": input.contentSha256,
    },
    expiresAt: 1,
    thumbnail: null,
  };
}

function intentFor(input: CreateUploadIntent, n = 1): UploadIntentResult {
  return {
    asset: {
      assetId: input.assetId,
      kind: input.kind,
      title: input.title,
      currentRevisionId: REVISION,
      contentType: input.contentType,
      sizeBytes: input.sizeBytes,
      contentSha256: input.contentSha256,
      durationSeconds: input.durationSeconds,
      hasThumbnail: false,
      derivedFromAssetId: null,
      autoUploadExcluded: false,
      createdAt: 1,
      updatedAt: 1,
    },
    revisionId: REVISION,
    status: "reserved",
    ticket: ticketFor(input, n),
  };
}

const shaOf = (bytes: Buffer) => createHash("sha256").update(bytes).digest("base64");

interface FetchCall {
  url: string;
  init: RequestInit;
  body: Buffer | null;
}

type FetchHandler = (call: FetchCall, index: number) => Response | Promise<Response>;

interface HarnessOptions {
  flag?: boolean;
  online?: boolean;
  account?: string | null;
  initial?: Record<string, PersistedTransfer[]>;
  isInCloud?: boolean;
  inspections?: Record<string, EnqueueInspection>;
  resolutions?: Record<string, UploadSourceResolution>;
  createIntent?: (token: string, input: CreateUploadIntent) => Promise<UploadIntentResult>;
  confirm?: (token: string, assetId: string, revisionId: string) => Promise<unknown>;
  cancelUpload?: (
    token: string,
    assetId: string,
    revisionId: string,
  ) => Promise<{ released: boolean }>;
  downloadUrl?: (token: string, assetId: string) => Promise<DownloadUrlResult>;
  downloads?: DownloadSourcePort | ((dir: string) => DownloadSourcePort);
  downloadFs?: Partial<DownloadRunnerFs>;
  prepare?: (dir: string) => Promise<void>;
  fetchHandler?: FetchHandler;
  fetchUsage?: () => Promise<StorageUsage>;
  sha256?: (path: string) => Promise<string>;
  fs?: Partial<UploadRunnerFs>;
  onUploadFinished?: () => Promise<void> | void;
  cancelRetryDelaysMs?: readonly number[];
  corruptStores?: string[];
  /** Where the queue is kept: the active server's folder. Defaults to the harness's own. */
  userDataDir?: string;
}

const harnesses: Array<{ dispose(): Promise<void> }> = [];

afterEach(async () => {
  for (const harness of harnesses.splice(0)) await harness.dispose();
});

async function createHarness(options: HarnessOptions = {}) {
  const dir = await mkdtemp(join(tmpdir(), "kaipu-transfer-service-"));
  const vault = join(dir, "vault");
  await mkdir(join(vault, ".kaipu"), { recursive: true });
  const bytesByAsset: Record<string, Buffer> = {
    [ASSET_A]: Buffer.from("demo bytes"),
    [ASSET_B]: Buffer.from("second bytes"),
    [ASSET_C]: Buffer.from("third bytes"),
  };
  const fileByAsset: Record<string, string> = {};
  const localByAsset: Record<string, string> = {
    [ASSET_A]: "Demo",
    [ASSET_B]: "Second",
    [ASSET_C]: "Third",
  };
  for (const assetId of [ASSET_A, ASSET_B, ASSET_C]) {
    fileByAsset[assetId] = join(vault, `${localByAsset[assetId]}.mp4`);
    await writeFile(fileByAsset[assetId]!, bytesByAsset[assetId]!);
  }
  if (options.corruptStores && options.corruptStores.length > 0) {
    await mkdir(join(dir, "cloud-transfers"), { recursive: true });
    for (const userId of options.corruptStores) {
      await writeFile(join(dir, "cloud-transfers", `${userId}.json`), "{not json");
    }
  }
  const userDataDir = options.userDataDir ?? dir;
  const store = new TransferStore(userDataDir);
  for (const [userId, transfers] of Object.entries(options.initial ?? {})) {
    await store.save(userId, transfers);
  }

  let flag = options.flag ?? true;
  let online = options.online ?? true;
  let account: { userId: string; token: string } | null =
    options.account === null ? null : { userId: options.account ?? "u1", token: "tok-1" };
  let fetchHandler: FetchHandler =
    options.fetchHandler ?? (async () => new Response(null, { status: 200 }));
  const fetchCalls: FetchCall[] = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const body =
      init?.body instanceof Uint8Array
        ? Buffer.from(init.body)
        : init?.body
          ? Buffer.from(
              await new Response(init.body as BodyInit)
                .arrayBuffer()
                .catch(() => new ArrayBuffer(0)),
            )
          : null;
    const call: FetchCall = { url: String(input), init: init ?? {}, body };
    fetchCalls.push(call);
    return fetchHandler(call, fetchCalls.length);
  });

  const sourceFor = (assetId: string): UploadSource => ({
    workspaceId: WS,
    assetId,
    localId: localByAsset[assetId] ?? "Demo",
    kind: "recording",
    title: `Title ${assetId.slice(0, 4)}`,
    durationSeconds: 2,
    derivedFromAssetId: null,
    filePath: fileByAsset[assetId] ?? fileByAsset[ASSET_A]!,
    thumbnailPath: null,
  });
  const inspections: Record<string, EnqueueInspection> = options.inspections ?? {};
  const resolutions: Record<string, UploadSourceResolution> = options.resolutions ?? {};
  const sources: TransferSourcePort = {
    inspect: vi.fn(async (_workspaceId, localId) => {
      if (localId in inspections) return inspections[localId]!;
      const assetId = Object.keys(localByAsset).find((id) => localByAsset[id] === localId);
      return assetId ? { kind: "ok" as const, assetId } : { kind: "not-found" as const };
    }),
    resolve: vi.fn(async (_workspaceId, assetId) => {
      if (assetId in resolutions) return resolutions[assetId]!;
      const source = sourceFor(assetId);
      return { kind: "ok" as const, source };
    }),
  };

  let intentCount = 0;
  const createIntentMock = vi.fn(
    options.createIntent ??
      (async (_token: string, input: CreateUploadIntent) => {
        intentCount += 1;
        return intentFor(input, intentCount);
      }),
  );
  const confirmMock = vi.fn(options.confirm ?? (async () => ({})));
  const cancelMock = vi.fn(options.cancelUpload ?? (async () => ({ released: true })));
  const downloadUrlMock = vi.fn(
    options.downloadUrl ??
      (async (): Promise<DownloadUrlResult> => {
        throw new Error("download-url not configured in this test");
      }),
  );
  const assets: CloudAssetsPort = {
    createUploadIntent: createIntentMock,
    confirmUpload: confirmMock,
    cancelUpload: cancelMock,
    downloadUrl: downloadUrlMock,
  };
  const downloads: DownloadSourcePort =
    typeof options.downloads === "function"
      ? options.downloads(dir)
      : (options.downloads ?? {
          catalogEntry: async () => null,
          location: async () => ({ kind: "cloud" }),
          resolve: async () => ({ kind: "not-in-cloud" }),
          cleanupPart: async () => {},
        });
  await options.prepare?.(dir);

  let idCount = 0;
  const onUploadFinished = vi.fn(options.onUploadFinished ?? (async () => {}));
  const onTransfersChanged = vi.fn();
  const onLibraryChanged = vi.fn();
  const logs: unknown[][] = [];
  const deps: CloudTransferServiceDeps = {
    account: () => account,
    onAccountChanged: () => () => {},
    flagOn: () => flag,
    userDataDir,
    sources,
    downloads,
    fetchUsage: options.fetchUsage ?? (async () => usage()),
    assets,
    isInCloud: async () => options.isInCloud ?? false,
    isOnline: () => online,
    offlinePollMs: 20,
    now: () => Date.now(),
    newId: () => {
      idCount += 1;
      return `00000000-0000-4000-8000-${String(idCount).padStart(12, "0")}`;
    },
    fetch: fetchMock as unknown as typeof fetch,
    ...(options.sha256 ? { sha256: options.sha256 } : {}),
    ...(options.fs ? { fs: options.fs } : {}),
    ...(options.downloadFs ? { downloadFs: options.downloadFs } : {}),
    onTransfersChanged,
    onLibraryChanged,
    onUploadFinished,
    ...(options.cancelRetryDelaysMs ? { cancelRetryDelaysMs: options.cancelRetryDelaysMs } : {}),
    log: (...args: unknown[]) => {
      logs.push(args);
    },
  };
  const service = new CloudTransferService(deps);
  await service.ready();

  const rawFile = readFile;
  const harness = {
    dir,
    vault,
    store,
    service,
    sources,
    assets,
    createIntent: createIntentMock,
    confirm: confirmMock,
    cancelUpload: cancelMock,
    downloadUrl: downloadUrlMock,
    downloads,
    fetchCalls,
    fetchMock,
    onUploadFinished,
    onTransfersChanged,
    onLibraryChanged,
    logs,
    bytesByAsset,
    fileByAsset,
    localByAsset,
    shaOfAsset: async (assetId: string) => shaOf(await rawFile(fileByAsset[assetId]!)),
    setFlag: (on: boolean) => {
      flag = on;
    },
    setOnline: (on: boolean) => {
      online = on;
      service.setOnline(on);
    },
    setFetchHandler: (handler: FetchHandler) => {
      fetchHandler = handler;
    },
    setAccount: async (userId: string | null) => {
      account = userId === null ? null : { userId, token: `tok-${userId}` };
      await service.handleAccountChanged(userId);
    },
    dispose: async () => {
      service.dispose();
      await new Promise((resolve) => setTimeout(resolve, 40));
      await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 });
    },
  };
  harnesses.push(harness);
  return harness;
}

describe("CloudTransferService — flag and enqueue validation", () => {
  it("refuses every command while the flag is off and starts no queue", async () => {
    const queued: PersistedTransfer = {
      transferId: "00000000-0000-4000-8000-000000000099",
      direction: "upload",
      assetId: ASSET_A,
      localId: "Demo",
      workspaceId: WS,
      state: "queued",
      intentKey: null,
      revisionId: null,
      attempts: 0,
      bytesTotal: null,
      bytesDone: null,
      error: null,
      missingBytes: null,
      createdAt: 1,
      updatedAt: 1,
    };
    const h = await createHarness({ flag: false, initial: { u1: [queued] } });
    expect(await h.service.subscribe()).toEqual({ ok: false, reason: "flag-off" });
    expect(
      await h.service.enqueueUpload({ workspaceId: WS, localId: "Demo", assetId: ASSET_A }),
    ).toEqual({
      ok: false,
      reason: "flag-off",
    });
    expect(await h.service.cancel(queued.transferId)).toEqual({ ok: false, reason: "flag-off" });
    expect(await h.service.retry(queued.transferId)).toEqual({ ok: false, reason: "flag-off" });
    expect(await h.service.retryAllPending()).toEqual({ ok: false, reason: "flag-off" });
    expect(await h.service.clearFinished()).toEqual({ ok: false, reason: "flag-off" });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(h.sources.resolve).not.toHaveBeenCalled();
    expect(h.createIntent).not.toHaveBeenCalled();
    expect(h.fetchCalls).toHaveLength(0);

    // Turning the flag on starts the waiting queued item.
    h.setFlag(true);
    h.service.onFlagChanged();
    await waitUntil(async () => {
      const sub = await h.service.subscribe();
      return sub.ok && sub.transfers.length === 0;
    });
    expect(h.createIntent).toHaveBeenCalledTimes(1);
  });

  it("does not load, mutate, persist or emit on account or online changes while off", async () => {
    const queued: PersistedTransfer = {
      transferId: "00000000-0000-4000-8000-000000000031",
      direction: "upload",
      assetId: ASSET_A,
      localId: "Demo",
      workspaceId: WS,
      state: "queued",
      intentKey: null,
      revisionId: null,
      attempts: 0,
      bytesTotal: null,
      bytesDone: null,
      error: null,
      missingBytes: null,
      createdAt: 1,
      updatedAt: 1,
    };
    const h = await createHarness({ flag: false, initial: { u1: [queued] } });
    const storeFile = join(h.dir, "cloud-transfers", "u1.json");
    const before = await readFile(storeFile, "utf-8");
    h.setOnline(false);
    h.setOnline(true);
    await h.setAccount("u2");
    await h.setAccount(null);
    await h.setAccount("u1");
    expect(h.onTransfersChanged).not.toHaveBeenCalled();
    expect(h.onLibraryChanged).not.toHaveBeenCalled();
    expect(await readFile(storeFile, "utf-8")).toBe(before);
    expect(h.createIntent).not.toHaveBeenCalled();
    expect(h.service.isUploading(WS, "Demo", ASSET_A)).toBe(false);
    expect(h.service.transferForAsset(ASSET_A)).toBeNull();
    expect(h.store.path("u2")).not.toBe(storeFile);
  });

  it("resumes paused-auth items and emits when the flag turns on", async () => {
    const paused: PersistedTransfer = {
      transferId: "00000000-0000-4000-8000-000000000032",
      direction: "upload",
      assetId: ASSET_A,
      localId: "Demo",
      workspaceId: WS,
      state: "paused-auth",
      intentKey: null,
      revisionId: null,
      attempts: 0,
      bytesTotal: null,
      bytesDone: null,
      error: null,
      missingBytes: null,
      createdAt: 1,
      updatedAt: 1,
    };
    const h = await createHarness({ flag: false, online: false, initial: { u1: [paused] } });
    h.setFlag(true);
    h.service.onFlagChanged();
    await waitUntil(async () => {
      const sub = await h.service.subscribe();
      return (
        sub.ok &&
        sub.transfers[0]?.state === "queued" &&
        (await h.store.load("u1"))[0]?.state === "queued"
      );
    });
    expect(h.onTransfersChanged).toHaveBeenCalled();
    expect(h.onLibraryChanged).toHaveBeenCalled();
  });

  it("turns off holds and aborts the running attempt when the flag turns off", async () => {
    let fetchStarted!: () => void;
    const started = new Promise<void>((resolve) => (fetchStarted = resolve));
    let aborted = false;
    const h = await createHarness({
      fetchHandler: async ({ init }) => {
        fetchStarted();
        return await new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener("abort", () => {
            aborted = true;
            reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
          });
        });
      },
    });
    const shaBefore = await h.shaOfAsset(ASSET_A);
    const result = await h.service.enqueueUpload({
      workspaceId: WS,
      localId: "Demo",
      assetId: ASSET_A,
    });
    expect(result.ok).toBe(true);
    await started;
    expect(h.service.isUploading(WS, "Demo", ASSET_A)).toBe(true);
    expect(h.service.transferForAsset(ASSET_A)?.state).toBe("uploading");
    expect(h.service.transferForAsset(ASSET_A)?.direction).toBe("upload");

    h.setFlag(false);
    h.service.onFlagChanged();
    await waitUntil(async () => (await h.store.load("u1"))[0]?.state === "queued");
    expect(aborted).toBe(true);
    expect(h.service.isUploading(WS, "Demo", ASSET_A)).toBe(false);
    expect(h.service.transferForAsset(ASSET_A)).toBeNull();
    expect(await h.shaOfAsset(ASSET_A)).toBe(shaBefore);
    expect(h.createIntent).toHaveBeenCalledTimes(1);

    h.setFlag(true);
    h.service.onFlagChanged();
    await waitUntil(async () => {
      const sub = await h.service.subscribe();
      return sub.ok && sub.transfers.length === 0;
    });
    expect(h.confirm).toHaveBeenCalledTimes(1);
  });

  it("returns typed refusals for every enqueue precondition", async () => {
    const h = await createHarness({ account: null });
    expect(
      await h.service.enqueueUpload({ workspaceId: WS, localId: "Demo", assetId: ASSET_A }),
    ).toEqual({
      ok: false,
      reason: "signed-out",
    });
    await h.setAccount("u1");
    expect(
      await h.service.enqueueUpload({ workspaceId: WS, localId: "../x", assetId: ASSET_A }),
    ).toEqual({
      ok: false,
      reason: "invalid-id",
    });
    expect(
      await h.service.enqueueUpload({ workspaceId: WS, localId: "Demo", assetId: "nope" }),
    ).toEqual({
      ok: false,
      reason: "invalid-id",
    });
    expect(
      await h.service.enqueueUpload({ workspaceId: "", localId: "Demo", assetId: ASSET_A }),
    ).toEqual({
      ok: false,
      reason: "invalid-id",
    });
    expect(
      await h.service.enqueueUpload({ workspaceId: WS, localId: "Missing", assetId: ASSET_A }),
    ).toEqual({
      ok: false,
      reason: "not-found",
    });

    const cases: Array<[EnqueueInspection, string]> = [
      [{ kind: "gif" }, "gif"],
      [{ kind: "metadata-issue" }, "metadata-issue"],
      [{ kind: "evicted" }, "evicted"],
      [{ kind: "still-copying" }, "still-copying"],
      [{ kind: "workspace-unavailable" }, "workspace-unavailable"],
      [{ kind: "local-only" }, "local-only"],
      [{ kind: "ok", assetId: ASSET_B }, "asset-mismatch"],
    ];
    for (const [inspection, reason] of cases) {
      const scoped = await createHarness({ inspections: { Demo: inspection } });
      expect(
        await scoped.service.enqueueUpload({ workspaceId: WS, localId: "Demo", assetId: ASSET_A }),
      ).toEqual({ ok: false, reason });
    }

    const inCloud = await createHarness({ isInCloud: true });
    expect(
      await inCloud.service.enqueueUpload({ workspaceId: WS, localId: "Demo", assetId: ASSET_A }),
    ).toEqual({ ok: false, reason: "already-in-cloud" });
  });

  it("re-checks duplicate, active account and flag synchronously before adding", async () => {
    const gate = deferred<void>();
    const h = await createHarness();
    h.sources.inspect = vi.fn(async () => {
      await gate.promise;
      return { kind: "ok" as const, assetId: ASSET_A };
    });
    const first = h.service.enqueueUpload({ workspaceId: WS, localId: "Demo", assetId: ASSET_A });
    const second = h.service.enqueueUpload({ workspaceId: WS, localId: "Demo", assetId: ASSET_A });
    gate.resolve();
    const results = await Promise.all([first, second]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.find((r) => !r.ok)).toEqual({ ok: false, reason: "already-uploading" });

    const flagGate = deferred<void>();
    const flagHarness = await createHarness();
    flagHarness.sources.inspect = vi.fn(async () => {
      await flagGate.promise;
      return { kind: "ok" as const, assetId: ASSET_A };
    });
    const pendingFlag = flagHarness.service.enqueueUpload({
      workspaceId: WS,
      localId: "Demo",
      assetId: ASSET_A,
    });
    flagHarness.setFlag(false);
    flagGate.resolve();
    await expect(pendingFlag).resolves.toEqual({ ok: false, reason: "flag-off" });
    expect(await flagHarness.store.load("u1")).toEqual([]);

    const accountGate = deferred<void>();
    const accountHarness = await createHarness();
    accountHarness.sources.inspect = vi.fn(async () => {
      await accountGate.promise;
      return { kind: "ok" as const, assetId: ASSET_A };
    });
    const pendingAccount = accountHarness.service.enqueueUpload({
      workspaceId: WS,
      localId: "Demo",
      assetId: ASSET_A,
    });
    await accountHarness.setAccount("u2");
    accountGate.resolve();
    await expect(pendingAccount).resolves.toEqual({ ok: false, reason: "signed-out" });
    expect(await accountHarness.store.load("u1")).toEqual([]);
  });

  it("serializes enqueue under the item lock so the hold exists before trash or move runs", async () => {
    const gate = deferred<void>();
    const order: string[] = [];
    const h = await createHarness({ online: false });
    h.sources.inspect = vi.fn(async () => {
      order.push("inspect-start");
      await gate.promise;
      order.push("inspect-end");
      return { kind: "ok" as const, assetId: ASSET_A };
    });
    const enqueuing = h.service.enqueueUpload({
      workspaceId: WS,
      localId: "Demo",
      assetId: ASSET_A,
    });
    await waitUntil(async () => order.includes("inspect-start"));
    const trash = withItemLock(WS, "Demo", async () => {
      order.push("trash");
      return h.service.isUploading(WS, "Demo", ASSET_A);
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(order).toEqual(["inspect-start"]);
    gate.resolve();
    const [result, held] = await Promise.all([enqueuing, trash]);
    expect(result.ok).toBe(true);
    expect(held).toBe(true);
    expect(order).toEqual(["inspect-start", "inspect-end", "trash"]);
  });

  it("waits for an item mutation lock before inspecting and refuses a gone item", async () => {
    const h = await createHarness({ online: false });
    const order: string[] = [];
    const inspect = vi.fn(async () => ({ kind: "not-found" as const }));
    h.sources.inspect = inspect;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const mutation = withItemLock(WS, "Demo", async () => {
      order.push("mutation-start");
      await gate;
      order.push("mutation-end");
    });
    await waitUntil(async () => order.includes("mutation-start"));
    const enqueuing = h.service.enqueueUpload({
      workspaceId: WS,
      localId: "Demo",
      assetId: ASSET_A,
    });
    try {
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(order).toEqual(["mutation-start"]);
      expect(inspect).not.toHaveBeenCalled();
    } finally {
      release();
      await mutation;
    }
    await expect(enqueuing).resolves.toEqual({ ok: false, reason: "not-found" });
    expect(inspect).toHaveBeenCalledTimes(1);
  });

  it("refuses enqueue when the transfer store is blocked", async () => {
    const h = await createHarness({ corruptStores: ["u1"] });
    const path = join(h.dir, "cloud-transfers", "u1.json");
    const before = await readFile(path, "utf-8");
    await expect(
      h.service.enqueueUpload({ workspaceId: WS, localId: "Demo", assetId: ASSET_A }),
    ).resolves.toEqual({ ok: false, reason: "store-unavailable" });
    expect(await readFile(path, "utf-8")).toBe(before);
    expect(await h.service.subscribe()).toEqual({ ok: true, transfers: [] });
    expect(h.createIntent).not.toHaveBeenCalled();
  });

  it("reports enqueue failure without admitting a record when saving fails", async () => {
    const h = await createHarness();
    const spy = vi.spyOn(TransferStore.prototype, "save").mockRejectedValue(new Error("disk full"));
    try {
      await expect(
        h.service.enqueueUpload({ workspaceId: WS, localId: "Demo", assetId: ASSET_A }),
      ).resolves.toEqual({ ok: false, reason: "store-unavailable" });
      expect(await h.service.subscribe()).toEqual({ ok: true, transfers: [] });
      expect(h.createIntent).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  it("does not create an intent when the intent key cannot be persisted", async () => {
    const h = await createHarness();
    const realSave = TransferStore.prototype.save;
    const spy = vi.spyOn(TransferStore.prototype, "save").mockImplementation(async function (
      this: TransferStore,
      userId,
      transfers,
    ) {
      if (transfers.some((transfer) => transfer.intentKey !== null)) {
        throw new Error("disk full");
      }
      return realSave.call(this, userId, transfers);
    });
    try {
      const result = await h.service.enqueueUpload({
        workspaceId: WS,
        localId: "Demo",
        assetId: ASSET_A,
      });
      expect(result.ok).toBe(true);
      await waitUntil(async () => {
        const sub = await h.service.subscribe();
        return sub.ok && sub.transfers[0]?.state === "failed";
      });
      expect(h.createIntent).not.toHaveBeenCalled();
      expect(h.fetchCalls).toHaveLength(0);
    } finally {
      spy.mockRestore();
    }
  });

  it("resumes auth-paused uploads after an overlapping same-account sign-in", async () => {
    const abortGate = deferred<void>();
    let fetchStarted!: () => void;
    const started = new Promise<void>((resolve) => (fetchStarted = resolve));
    let calls = 0;
    const h = await createHarness({
      fetchHandler: async ({ init }) => {
        calls += 1;
        if (calls === 1) {
          fetchStarted();
          await new Promise<void>((_resolve, reject) => {
            init.signal?.addEventListener("abort", async () => {
              await abortGate.promise;
              reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
            });
          });
        }
        return new Response(null, { status: 200 });
      },
    });
    await h.service.enqueueUpload({ workspaceId: WS, localId: "Demo", assetId: ASSET_A });
    await started;
    const realSave = TransferStore.prototype.save;
    let releaseSave!: () => void;
    const saveGate = new Promise<void>((resolve) => (releaseSave = resolve));
    let gated = false;
    const spy = vi.spyOn(TransferStore.prototype, "save").mockImplementation(async function (
      this: TransferStore,
      userId,
      transfers,
    ) {
      if (!gated) {
        gated = true;
        await saveGate;
      }
      return realSave.call(this, userId, transfers);
    });
    try {
      const signOut = h.setAccount(null);
      await waitUntil(async () => gated);
      const signIn = h.setAccount("u1");
      await new Promise((resolve) => setTimeout(resolve, 10));
      releaseSave();
      await signOut;
      abortGate.resolve();
      await signIn;
      await waitUntil(async () => {
        const sub = await h.service.subscribe();
        return sub.ok && sub.transfers.length === 0;
      });
      expect(h.confirm).toHaveBeenCalledTimes(1);
    } finally {
      releaseSave();
      spy.mockRestore();
    }
  });

  it("waits for a pending intent before cancelling its late revision", async () => {
    const intentGate = deferred<UploadIntentResult>();
    let intentInput: CreateUploadIntent | null = null;
    const h = await createHarness({
      createIntent: async (_token, input) => {
        intentInput = input;
        return intentGate.promise;
      },
    });
    const result = await h.service.enqueueUpload({
      workspaceId: WS,
      localId: "Demo",
      assetId: ASSET_A,
    });
    const transferId = result.ok ? result.transferId : "";
    await waitUntil(async () => h.createIntent.mock.calls.length === 1);
    const cancelling = h.service.cancel(transferId);
    try {
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(await h.service.subscribe()).toMatchObject({
        ok: true,
        transfers: [{ transferId, state: "cancelling" }],
      });
      expect(h.cancelUpload).not.toHaveBeenCalled();
    } finally {
      intentGate.resolve({ ...intentFor(intentInput!, 1), revisionId: "rev-late" });
    }
    await expect(cancelling).resolves.toEqual({ ok: true });
    expect(h.cancelUpload).toHaveBeenCalledWith("tok-1", ASSET_A, "rev-late");
    expect(h.fetchCalls).toHaveLength(0);
    expect(await h.service.subscribe()).toEqual({ ok: true, transfers: [] });
  });

  it("waits for a pending intent when cancelled after flag-off and cancels the late revision", async () => {
    const intentGate = deferred<UploadIntentResult>();
    let intentInput: CreateUploadIntent | null = null;
    const h = await createHarness({
      createIntent: async (_token, input) => {
        intentInput = input;
        return intentGate.promise;
      },
    });
    const result = await h.service.enqueueUpload({
      workspaceId: WS,
      localId: "Demo",
      assetId: ASSET_A,
    });
    const transferId = result.ok ? result.transferId : "";
    await waitUntil(async () => h.createIntent.mock.calls.length === 1);
    h.setFlag(false);
    h.service.onFlagChanged();
    h.setFlag(true);
    h.service.onFlagChanged();
    const cancelling = h.service.cancel(transferId);
    try {
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(await h.service.subscribe()).toMatchObject({
        ok: true,
        transfers: [{ transferId, state: "cancelling" }],
      });
      expect(h.cancelUpload).not.toHaveBeenCalled();
    } finally {
      intentGate.resolve({ ...intentFor(intentInput!, 1), revisionId: "rev-late" });
    }
    await expect(cancelling).resolves.toEqual({ ok: true });
    expect(h.cancelUpload).toHaveBeenCalledWith("tok-1", ASSET_A, "rev-late");
    expect(h.createIntent).toHaveBeenCalledTimes(1);
    expect(h.fetchCalls).toHaveLength(0);
    expect(await h.service.subscribe()).toEqual({ ok: true, transfers: [] });
  });

  it("keeps a late revision returned after flag-off for cancellation", async () => {
    const intentGate = deferred<UploadIntentResult>();
    let intentInput: CreateUploadIntent | null = null;
    const h = await createHarness({
      createIntent: async (_token, input) => {
        intentInput = input;
        return intentGate.promise;
      },
    });
    const result = await h.service.enqueueUpload({
      workspaceId: WS,
      localId: "Demo",
      assetId: ASSET_A,
    });
    const transferId = result.ok ? result.transferId : "";
    await waitUntil(async () => h.createIntent.mock.calls.length === 1);
    h.setFlag(false);
    h.service.onFlagChanged();
    intentGate.resolve({ ...intentFor(intentInput!, 1), revisionId: "rev-late" });
    await waitUntil(async () => (await h.store.load("u1"))[0]?.revisionId === "rev-late");
    expect((await h.store.load("u1"))[0]?.state).toBe("queued");
    h.setOnline(false);
    h.setFlag(true);
    h.service.onFlagChanged();
    await waitUntil(async () => (await h.service.subscribe()).ok);
    await expect(h.service.cancel(transferId)).resolves.toEqual({ ok: true });
    expect(h.cancelUpload).toHaveBeenCalledWith("tok-1", ASSET_A, "rev-late");
  });

  it("serializes retry admission under the item lock", async () => {
    const failed: PersistedTransfer = {
      transferId: "00000000-0000-4000-8000-000000000086",
      direction: "upload",
      assetId: ASSET_A,
      localId: "Demo",
      workspaceId: WS,
      state: "failed",
      intentKey: null,
      revisionId: null,
      attempts: 0,
      bytesTotal: null,
      bytesDone: null,
      error: "network",
      missingBytes: null,
      createdAt: 1,
      updatedAt: 1,
    };
    const h = await createHarness({ online: false, initial: { u1: [failed] } });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const mutation = withItemLock(WS, "Demo", async () => {
      await gate;
    });
    const retrying = h.service.retry(failed.transferId);
    try {
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(await h.service.subscribe()).toMatchObject({
        ok: true,
        transfers: [{ transferId: failed.transferId, state: "failed" }],
      });
    } finally {
      release();
      await mutation;
    }
    await expect(retrying).resolves.toEqual({ ok: true });
    expect(await h.service.subscribe()).toMatchObject({
      ok: true,
      transfers: [{ transferId: failed.transferId, state: "queued" }],
    });
  });

  it("keeps a provisional enqueue out of the scheduler until its checkpoint succeeds", async () => {
    const h = await createHarness();
    const realSave = TransferStore.prototype.save;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let calls = 0;
    const spy = vi.spyOn(TransferStore.prototype, "save").mockImplementation(async function (
      this: TransferStore,
      userId,
      transfers,
    ) {
      calls += 1;
      if (calls === 1) await gate;
      return realSave.call(this, userId, transfers);
    });
    try {
      const enqueuing = h.service.enqueueUpload({
        workspaceId: WS,
        localId: "Demo",
        assetId: ASSET_A,
      });
      await waitUntil(async () => calls === 1);
      h.setOnline(true);
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(h.sources.resolve).not.toHaveBeenCalled();
      expect(h.createIntent).not.toHaveBeenCalled();
      release();
      await expect(enqueuing).resolves.toMatchObject({ ok: true });
      await waitUntil(async () => h.confirm.mock.calls.length === 1);
      expect(h.createIntent).toHaveBeenCalledTimes(1);
    } finally {
      release();
      spy.mockRestore();
    }
  });

  it("does not start a provisional upload when its checkpoint fails after scheduling", async () => {
    const h = await createHarness();
    const realSave = TransferStore.prototype.save;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let calls = 0;
    const spy = vi.spyOn(TransferStore.prototype, "save").mockImplementation(async function (
      this: TransferStore,
      userId,
      transfers,
    ) {
      calls += 1;
      if (calls === 1) {
        await gate;
        throw new Error("disk full");
      }
      return realSave.call(this, userId, transfers);
    });
    try {
      const enqueuing = h.service.enqueueUpload({
        workspaceId: WS,
        localId: "Demo",
        assetId: ASSET_A,
      });
      await waitUntil(async () => calls === 1);
      h.setOnline(true);
      await new Promise((resolve) => setTimeout(resolve, 10));
      release();
      await expect(enqueuing).resolves.toEqual({ ok: false, reason: "store-unavailable" });
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(h.sources.resolve).not.toHaveBeenCalled();
      expect(h.createIntent).not.toHaveBeenCalled();
      expect(await h.service.subscribe()).toEqual({ ok: true, transfers: [] });
    } finally {
      release();
      spy.mockRestore();
    }
  });

  it("lets a mutation arriving after Retry wins the item lock see the upload hold", async () => {
    const failed: PersistedTransfer = {
      transferId: "00000000-0000-4000-8000-000000000093",
      direction: "upload",
      assetId: ASSET_A,
      localId: "Demo",
      workspaceId: WS,
      state: "failed",
      intentKey: null,
      revisionId: null,
      attempts: 0,
      bytesTotal: null,
      bytesDone: null,
      error: "network",
      missingBytes: null,
      createdAt: 1,
      updatedAt: 1,
    };
    const h = await createHarness({ online: false, initial: { u1: [failed] } });
    let resolveInside!: () => void;
    const inside = new Promise<void>((resolve) => (resolveInside = resolve));
    let releaseInside!: () => void;
    const gate = new Promise<void>((resolve) => (releaseInside = resolve));
    let calls = 0;
    h.sources.resolve = vi.fn(async () => {
      calls += 1;
      if (calls === 2) {
        resolveInside();
        await gate;
      }
      return {
        kind: "ok" as const,
        source: {
          workspaceId: WS,
          assetId: ASSET_A,
          localId: "Demo",
          kind: "recording" as const,
          title: "T",
          durationSeconds: 1,
          derivedFromAssetId: null,
          filePath: h.fileByAsset[ASSET_A]!,
          thumbnailPath: null,
        },
      };
    });
    const retrying = h.service.retry(failed.transferId);
    try {
      await inside;
      const mutation = withItemLock(WS, "Demo", async () =>
        h.service.isUploading(WS, "Demo", ASSET_A),
      );
      releaseInside();
      const [result, held] = await Promise.all([retrying, mutation]);
      expect(result).toEqual({ ok: true });
      expect(held).toBe(true);
      expect(await h.service.subscribe()).toMatchObject({
        ok: true,
        transfers: [{ transferId: failed.transferId, state: "queued" }],
      });
    } finally {
      releaseInside();
    }
  });

  it("requires a durable intent key again when retrying after a checkpoint failure", async () => {
    const h = await createHarness();
    let resolveCalls = 0;
    const realResolve = h.sources.resolve;
    h.sources.resolve = vi.fn(async (workspaceId, assetId) => {
      resolveCalls += 1;
      return realResolve(workspaceId, assetId);
    });
    const realSave = TransferStore.prototype.save;
    let intentKeySaves = 0;
    const spy = vi.spyOn(TransferStore.prototype, "save").mockImplementation(async function (
      this: TransferStore,
      userId,
      transfers,
    ) {
      if (transfers.some((transfer) => transfer.intentKey !== null)) {
        intentKeySaves += 1;
        throw new Error("disk full");
      }
      return realSave.call(this, userId, transfers);
    });
    try {
      const result = await h.service.enqueueUpload({
        workspaceId: WS,
        localId: "Demo",
        assetId: ASSET_A,
      });
      const transferId = result.ok ? result.transferId : "";
      await waitUntil(async () => {
        const sub = await h.service.subscribe();
        return sub.ok && sub.transfers[0]?.state === "failed";
      });
      const savesBefore = intentKeySaves;
      const resolvesBefore = resolveCalls;
      await expect(h.service.retry(transferId)).resolves.toEqual({ ok: true });
      await waitUntil(async () => {
        const sub = await h.service.subscribe();
        return resolveCalls > resolvesBefore && sub.ok && sub.transfers[0]?.state === "failed";
      });
      expect(intentKeySaves).toBeGreaterThan(savesBefore);
      expect(h.createIntent).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  it("does not leave a provisional enqueue on disk when an earlier save overlaps", async () => {
    const failed: PersistedTransfer = {
      transferId: "00000000-0000-4000-8000-000000000087",
      direction: "upload",
      assetId: ASSET_A,
      localId: "Demo",
      workspaceId: WS,
      state: "failed",
      intentKey: null,
      revisionId: null,
      attempts: 0,
      bytesTotal: null,
      bytesDone: null,
      error: "network",
      missingBytes: null,
      createdAt: 1,
      updatedAt: 1,
    };
    const h = await createHarness({ online: false, initial: { u1: [failed] } });
    const realSave = TransferStore.prototype.save;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let calls = 0;
    const spy = vi.spyOn(TransferStore.prototype, "save").mockImplementation(async function (
      this: TransferStore,
      userId,
      transfers,
    ) {
      calls += 1;
      if (calls === 1) await gate;
      if (calls >= 2) throw new Error("disk full");
      return realSave.call(this, userId, transfers);
    });
    try {
      const retrying = h.service.retry(failed.transferId);
      await waitUntil(async () => calls === 1);
      const enqueueing = h.service.enqueueUpload({
        workspaceId: WS,
        localId: "Second",
        assetId: ASSET_B,
      });
      await new Promise((resolve) => setTimeout(resolve, 10));
      release();
      await expect(retrying).resolves.toEqual({ ok: true });
      await expect(enqueueing).resolves.toEqual({ ok: false, reason: "store-unavailable" });
      const stored = JSON.parse(
        await readFile(join(h.dir, "cloud-transfers", "u1.json"), "utf-8"),
      ) as { transfers: PersistedTransfer[] };
      expect(stored.transfers.map((transfer) => transfer.assetId)).toEqual([ASSET_A]);
    } finally {
      release();
      spy.mockRestore();
    }
  });

  it("refuses retry when the source is gone", async () => {
    const failed: PersistedTransfer = {
      transferId: "00000000-0000-4000-8000-000000000088",
      direction: "upload",
      assetId: ASSET_A,
      localId: "Demo",
      workspaceId: WS,
      state: "failed",
      intentKey: null,
      revisionId: null,
      attempts: 0,
      bytesTotal: null,
      bytesDone: null,
      error: "network",
      missingBytes: null,
      createdAt: 1,
      updatedAt: 1,
    };
    const h = await createHarness({ online: false, initial: { u1: [failed] } });
    h.sources.resolve = vi.fn(async () => ({ kind: "not-found" as const }));
    await expect(h.service.retry(failed.transferId)).resolves.toEqual({
      ok: false,
      reason: "not-found",
    });
    expect(await h.service.subscribe()).toMatchObject({
      ok: true,
      transfers: [{ transferId: failed.transferId, state: "failed" }],
    });
    expect(h.createIntent).not.toHaveBeenCalled();
  });

  it("retries under the current item id resolved by assetId after a rename", async () => {
    const failed: PersistedTransfer = {
      transferId: "00000000-0000-4000-8000-000000000089",
      direction: "upload",
      assetId: ASSET_A,
      localId: "OldName",
      workspaceId: WS,
      state: "failed",
      intentKey: null,
      revisionId: null,
      attempts: 0,
      bytesTotal: null,
      bytesDone: null,
      error: "network",
      missingBytes: null,
      createdAt: 1,
      updatedAt: 1,
    };
    const h = await createHarness({ online: false, initial: { u1: [failed] } });
    h.sources.resolve = vi.fn(async () => ({
      kind: "ok" as const,
      source: {
        workspaceId: WS,
        assetId: ASSET_A,
        localId: "NewName",
        kind: "recording" as const,
        title: "T",
        durationSeconds: 1,
        derivedFromAssetId: null,
        filePath: h.fileByAsset[ASSET_A]!,
        thumbnailPath: null,
      },
    }));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const mutation = withItemLock(WS, "NewName", async () => {
      await gate;
    });
    const retrying = h.service.retry(failed.transferId);
    try {
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(await h.service.subscribe()).toMatchObject({
        ok: true,
        transfers: [{ transferId: failed.transferId, state: "failed" }],
      });
    } finally {
      release();
      await mutation;
    }
    await expect(retrying).resolves.toEqual({ ok: true });
    expect(await h.service.subscribe()).toMatchObject({
      ok: true,
      transfers: [{ transferId: failed.transferId, state: "queued" }],
    });
    expect((await h.store.load("u1"))[0]?.localId).toBe("NewName");
  });

  it("waits for an item mutation lock and refuses retry of a removed source", async () => {
    const failed: PersistedTransfer = {
      transferId: "00000000-0000-4000-8000-000000000090",
      direction: "upload",
      assetId: ASSET_A,
      localId: "Demo",
      workspaceId: WS,
      state: "failed",
      intentKey: null,
      revisionId: null,
      attempts: 0,
      bytesTotal: null,
      bytesDone: null,
      error: "network",
      missingBytes: null,
      createdAt: 1,
      updatedAt: 1,
    };
    const h = await createHarness({ online: false, initial: { u1: [failed] } });
    let gone = false;
    const resolve = vi.fn(async () =>
      gone
        ? { kind: "not-found" as const }
        : {
            kind: "ok" as const,
            source: {
              workspaceId: WS,
              assetId: ASSET_A,
              localId: "Demo",
              kind: "recording" as const,
              title: "T",
              durationSeconds: 1,
              derivedFromAssetId: null,
              filePath: h.fileByAsset[ASSET_A]!,
              thumbnailPath: null,
            },
          },
    );
    h.sources.resolve = resolve;
    let release!: () => void;
    const gate = new Promise<void>((resolveGate) => (release = resolveGate));
    let locked!: () => void;
    const started = new Promise<void>((resolveStarted) => (locked = resolveStarted));
    const mutation = withItemLock(WS, "Demo", async () => {
      locked();
      await gate;
    });
    await started;
    const retrying = h.service.retry(failed.transferId);
    try {
      await waitUntil(async () => resolve.mock.calls.length === 1);
      gone = true;
    } finally {
      release();
      await mutation;
    }
    await expect(retrying).resolves.toEqual({ ok: false, reason: "not-found" });
    expect(await h.service.subscribe()).toMatchObject({
      ok: true,
      transfers: [{ transferId: failed.transferId, state: "failed" }],
    });
  });

  it("skips gone sources when retrying all pending", async () => {
    const failedGone: PersistedTransfer = {
      transferId: "00000000-0000-4000-8000-000000000091",
      direction: "upload",
      assetId: ASSET_A,
      localId: "Demo",
      workspaceId: WS,
      state: "failed",
      intentKey: null,
      revisionId: null,
      attempts: 0,
      bytesTotal: null,
      bytesDone: null,
      error: "network",
      missingBytes: null,
      createdAt: 1,
      updatedAt: 1,
    };
    const failedHere: PersistedTransfer = {
      ...failedGone,
      transferId: "00000000-0000-4000-8000-000000000092",
      assetId: ASSET_B,
      localId: "Second",
    };
    const h = await createHarness({
      online: false,
      initial: { u1: [failedGone, failedHere] },
    });
    const resolve = vi.fn(async (_workspaceId: string, assetId: string) =>
      assetId === ASSET_A
        ? { kind: "not-found" as const }
        : {
            kind: "ok" as const,
            source: {
              workspaceId: WS,
              assetId: ASSET_B,
              localId: "Second",
              kind: "recording" as const,
              title: "T",
              durationSeconds: 1,
              derivedFromAssetId: null,
              filePath: h.fileByAsset[ASSET_B]!,
              thumbnailPath: null,
            },
          },
    );
    h.sources.resolve = resolve;
    await expect(h.service.retryAllPending()).resolves.toEqual({ ok: true });
    const sub = await h.service.subscribe();
    expect(sub).toMatchObject({ ok: true });
    if (sub.ok) {
      expect(Object.fromEntries(sub.transfers.map((t) => [t.assetId, t.state]))).toEqual({
        [ASSET_A]: "failed",
        [ASSET_B]: "queued",
      });
    }
  });

  it("returns the transfer id and refuses a duplicate active upload", async () => {
    const gate = deferred<void>();
    let fetchStarted!: () => void;
    const started = new Promise<void>((resolve) => (fetchStarted = resolve));
    const h = await createHarness({
      fetchHandler: async ({ init }) => {
        fetchStarted();
        await gate.promise;
        init.signal?.throwIfAborted();
        return new Response(null, { status: 200 });
      },
    });
    const first = await h.service.enqueueUpload({
      workspaceId: WS,
      localId: "Demo",
      assetId: ASSET_A,
    });
    expect(first).toEqual({
      ok: true,
      transferId: "00000000-0000-4000-8000-000000000001",
    });
    await started;
    expect(
      await h.service.enqueueUpload({ workspaceId: WS, localId: "Demo", assetId: ASSET_A }),
    ).toEqual({ ok: false, reason: "already-uploading" });
    gate.resolve();
    await waitUntil(async () => {
      const sub = await h.service.subscribe();
      return sub.ok && sub.transfers.length === 0;
    });
  });
});

describe("CloudTransferService — upload lifecycle", () => {
  it("uploads, holds the item while active, then releases it and refreshes the catalog", async () => {
    const gate = deferred<Response>();
    let fetchStarted!: () => void;
    const started = new Promise<void>((resolve) => (fetchStarted = resolve));
    const h = await createHarness({
      fetchHandler: async () => {
        fetchStarted();
        return gate.promise;
      },
    });
    const completed = vi.fn();
    const unsubscribe = h.service.onUploadCompleted(completed);
    const bytesBefore = await readFile(h.fileByAsset[ASSET_A]!);
    const result = await h.service.enqueueUpload({
      workspaceId: WS,
      localId: "Demo",
      assetId: ASSET_A,
    });
    expect(result.ok).toBe(true);
    const transferId = result.ok ? result.transferId : "";
    await started;
    expect(h.service.isUploading(WS, "Demo", ASSET_A)).toBe(true);
    expect(h.service.transferForAsset(ASSET_A)).toMatchObject({ state: "uploading" });
    const during = await h.service.subscribe();
    expect(during).toMatchObject({
      ok: true,
      transfers: [
        {
          transferId,
          direction: "upload",
          assetId: ASSET_A,
          state: "uploading",
          workspaceId: WS,
        },
      ],
    });
    if (during.ok) {
      expect(during.transfers[0]!.progress).toEqual({
        sentBytes: bytesBefore.length,
        totalBytes: bytesBefore.length,
      });
      const json = JSON.stringify(during);
      expect(json).not.toContain("upload.test");
      expect(json).not.toContain("tok-1");
      expect(json).not.toContain(REVISION);
    }
    gate.resolve(new Response(null, { status: 200 }));
    await waitUntil(async () => {
      const sub = await h.service.subscribe();
      return sub.ok && sub.transfers.length === 0 && h.onUploadFinished.mock.calls.length === 1;
    });
    expect(h.confirm).toHaveBeenCalledWith("tok-1", ASSET_A, REVISION);
    expect(h.onUploadFinished).toHaveBeenCalledTimes(1);
    expect(completed).toHaveBeenCalledWith({
      userId: "u1",
      transferId,
      assetId: ASSET_A,
      workspaceId: WS,
      createdCloudAsset: false,
      revisionId: REVISION,
    });
    unsubscribe();
    expect(h.service.isUploading(WS, "Demo", ASSET_A)).toBe(false);
    expect(h.service.transferForAsset(ASSET_A)).toBeNull();
    expect(await readFile(h.fileByAsset[ASSET_A]!)).toEqual(bytesBefore);
  });

  it("notifies completion listeners when the server commits while undo cancels", async () => {
    let confirmStarted!: () => void;
    const confirming = new Promise<void>((resolve) => (confirmStarted = resolve));
    const confirmGate = deferred<unknown>();
    const h = await createHarness({
      createIntent: async (_token, input) => {
        const base = intentFor(input, 1);
        return { ...base, asset: { ...base.asset, currentRevisionId: null } };
      },
      confirm: async () => {
        confirmStarted();
        return confirmGate.promise;
      },
    });
    const completed = vi.fn();
    h.service.onUploadCompleted(completed);
    const enqueued = await h.service.enqueueUpload({
      workspaceId: WS,
      localId: "Demo",
      assetId: ASSET_A,
    });
    expect(enqueued.ok).toBe(true);
    const transferId = enqueued.ok ? enqueued.transferId : "";
    await confirming;
    const cancelling = h.service.cancel(transferId);
    confirmGate.resolve({});
    expect(await cancelling).toEqual({ ok: true });
    await waitUntil(() => completed.mock.calls.length === 1);
    expect(completed).toHaveBeenCalledWith({
      userId: "u1",
      transferId,
      assetId: ASSET_A,
      workspaceId: WS,
      createdCloudAsset: true,
      revisionId: REVISION,
    });
    expect((await h.service.subscribe()).ok).toBe(true);
  });

  it("isolates a throwing upload-completion listener", async () => {
    const h = await createHarness();
    const second = vi.fn();
    h.service.onUploadCompleted(() => {
      throw new Error("listener boom");
    });
    h.service.onUploadCompleted(second);
    await h.service.enqueueUpload({ workspaceId: WS, localId: "Demo", assetId: ASSET_A });
    await waitUntil(async () => {
      const sub = await h.service.subscribe();
      return sub.ok && sub.transfers.length === 0 && h.onUploadFinished.mock.calls.length === 1;
    });
    expect(second).toHaveBeenCalledTimes(1);
    expect(h.onUploadFinished).toHaveBeenCalledTimes(1);
  });

  it("fails an evicted file with its own reason and never reads it or calls the server", async () => {
    const h = await createHarness({
      resolutions: { [ASSET_A]: { kind: "evicted" } },
    });
    const shaBefore = await h.shaOfAsset(ASSET_A);
    await h.service.enqueueUpload({ workspaceId: WS, localId: "Demo", assetId: ASSET_A });
    await waitUntil(async () => {
      const sub = await h.service.subscribe();
      return sub.ok && sub.transfers[0]?.state === "failed";
    });
    expect(await h.service.subscribe()).toMatchObject({
      ok: true,
      transfers: [{ state: "failed", error: "evicted", attempts: 0 }],
    });
    expect(h.createIntent).not.toHaveBeenCalled();
    expect(h.fetchCalls).toHaveLength(0);
    expect(h.confirm).not.toHaveBeenCalled();
    expect(await h.shaOfAsset(ASSET_A)).toBe(shaBefore);
  });

  it("starts the next queued upload after the active one is cancelled", async () => {
    let calls = 0;
    let firstStarted!: () => void;
    const started = new Promise<void>((resolve) => (firstStarted = resolve));
    const h = await createHarness({
      fetchHandler: async ({ init }) => {
        calls += 1;
        if (calls === 1) {
          firstStarted();
          await new Promise<void>((_resolve, reject) => {
            init.signal?.addEventListener("abort", () =>
              reject(Object.assign(new Error("aborted"), { name: "AbortError" })),
            );
          });
        }
        return new Response(null, { status: 200 });
      },
    });
    const first = await h.service.enqueueUpload({
      workspaceId: WS,
      localId: "Demo",
      assetId: ASSET_A,
    });
    const second = await h.service.enqueueUpload({
      workspaceId: WS,
      localId: "Second",
      assetId: ASSET_B,
    });
    expect(first.ok && second.ok).toBe(true);
    await started;
    const transferId = first.ok ? first.transferId : "";
    await expect(h.service.cancel(transferId)).resolves.toEqual({ ok: true });
    await waitUntil(async () => {
      const sub = await h.service.subscribe();
      return sub.ok && sub.transfers.length === 0;
    });
    expect(h.confirm).toHaveBeenCalledWith("tok-1", ASSET_B, REVISION);
    expect(h.createIntent).toHaveBeenCalledTimes(2);
  });

  it("keeps the source byte-identical after a terminal failure", async () => {
    const shaBefore = await (async () => {
      const h = await createHarness({
        confirm: async () => {
          throw { kind: "conflict", reason: "checksum" };
        },
      });
      return { h, sha: await h.shaOfAsset(ASSET_A) };
    })();
    const { h, sha } = shaBefore;
    const result = await h.service.enqueueUpload({
      workspaceId: WS,
      localId: "Demo",
      assetId: ASSET_A,
    });
    expect(result.ok).toBe(true);
    await waitUntil(async () => {
      const sub = await h.service.subscribe();
      return sub.ok && sub.transfers[0]?.state === "failed";
    });
    const sub = await h.service.subscribe();
    expect(sub).toMatchObject({
      ok: true,
      transfers: [{ state: "failed", error: "conflict", attempts: 0 }],
    });
    expect(await h.shaOfAsset(ASSET_A)).toBe(sha);
  });

  it("cancels an in-flight upload, shows cancelling until the server answers, and leaves the source untouched", async () => {
    const cancelGate = deferred<{ released: boolean }>();
    let cancelCalled!: () => void;
    const cancelStarted = new Promise<void>((resolve) => (cancelCalled = resolve));
    let fetchStarted!: () => void;
    const started = new Promise<void>((resolve) => (fetchStarted = resolve));
    const h = await createHarness({
      fetchHandler: async ({ init }) => {
        fetchStarted();
        return await new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener("abort", () => {
            reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
          });
        });
      },
      cancelUpload: async () => {
        cancelCalled();
        return cancelGate.promise;
      },
    });
    const shaBefore = await h.shaOfAsset(ASSET_A);
    const result = await h.service.enqueueUpload({
      workspaceId: WS,
      localId: "Demo",
      assetId: ASSET_A,
    });
    const transferId = result.ok ? result.transferId : "";
    await started;

    const cancelling = h.service.cancel(transferId);
    await cancelStarted;
    const during = await h.service.subscribe();
    expect(during).toMatchObject({
      ok: true,
      transfers: [{ transferId, state: "cancelling" }],
    });
    expect(await h.shaOfAsset(ASSET_A)).toBe(shaBefore);
    expect(h.cancelUpload).toHaveBeenCalledWith("tok-1", ASSET_A, REVISION);
    cancelGate.resolve({ released: true });
    await expect(cancelling).resolves.toEqual({ ok: true });
    await waitUntil(async () => {
      const sub = await h.service.subscribe();
      return sub.ok && sub.transfers.length === 0;
    });
    expect(await h.shaOfAsset(ASSET_A)).toBe(shaBefore);
  });

  it("never turns a cancel into paused-auth when cancelUpload answers 401", async () => {
    let cancelCalls = 0;
    let fetchStarted!: () => void;
    const started = new Promise<void>((resolve) => (fetchStarted = resolve));
    const h = await createHarness({
      fetchHandler: async ({ init }) => {
        fetchStarted();
        return await new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener("abort", () =>
            reject(Object.assign(new Error("aborted"), { name: "AbortError" })),
          );
        });
      },
      cancelUpload: async () => {
        cancelCalls += 1;
        if (cancelCalls === 1) throw { kind: "unauthorized" };
        return { released: true };
      },
    });
    const result = await h.service.enqueueUpload({
      workspaceId: WS,
      localId: "Demo",
      assetId: ASSET_A,
    });
    const transferId = result.ok ? result.transferId : "";
    await started;
    await expect(h.service.cancel(transferId)).resolves.toEqual({
      ok: false,
      reason: "signed-out",
    });
    await waitUntil(async () => {
      const sub = await h.service.subscribe();
      return sub.ok && sub.transfers[0]?.state === "cancelling";
    });
    await h.setAccount("u1");
    await waitUntil(async () => {
      const sub = await h.service.subscribe();
      return sub.ok && sub.transfers.length === 0;
    });
    expect(h.cancelUpload).toHaveBeenCalledTimes(2);
    expect(h.createIntent).toHaveBeenCalledTimes(1);
    expect(h.fetchCalls).toHaveLength(1);
  });

  it("finishes a persisted cancelling transfer after a crash without uploading it", async () => {
    const cancelling: PersistedTransfer = {
      transferId: "00000000-0000-4000-8000-000000000071",
      direction: "upload",
      assetId: ASSET_A,
      localId: "Demo",
      workspaceId: WS,
      state: "cancelling",
      intentKey: "key-old",
      revisionId: "rev-old",
      attempts: 1,
      bytesTotal: 12,
      bytesDone: null,
      error: null,
      missingBytes: null,
      createdAt: 1,
      updatedAt: 1,
    };
    const h = await createHarness({ initial: { u1: [cancelling] } });
    await waitUntil(async () => {
      const sub = await h.service.subscribe();
      return sub.ok && sub.transfers.length === 0;
    });
    expect(h.cancelUpload).toHaveBeenCalledWith("tok-1", ASSET_A, "rev-old");
    expect(h.createIntent).not.toHaveBeenCalled();
    expect(h.fetchCalls).toHaveLength(0);
  });

  it("keeps cancelling untouched across sign-out", async () => {
    const cancelling: PersistedTransfer = {
      transferId: "00000000-0000-4000-8000-000000000072",
      direction: "upload",
      assetId: ASSET_A,
      localId: "Demo",
      workspaceId: WS,
      state: "cancelling",
      intentKey: "key-old",
      revisionId: "rev-old",
      attempts: 0,
      bytesTotal: null,
      bytesDone: null,
      error: null,
      missingBytes: null,
      createdAt: 1,
      updatedAt: 1,
    };
    const gate = deferred<{ released: boolean }>();
    const h = await createHarness({
      initial: { u1: [cancelling] },
      cancelUpload: async () => gate.promise,
    });
    await waitUntil(async () => h.cancelUpload.mock.calls.length === 1);
    await h.setAccount(null);
    expect((await h.store.load("u1"))[0]?.state).toBe("cancelling");
    expect(h.cancelUpload).toHaveBeenCalledTimes(1);
    gate.resolve({ released: true });
    await waitUntil(async () => (await h.store.load("u1")).length === 0);
    expect(h.cancelUpload).toHaveBeenCalledTimes(1);
  });

  it("lets other uploads proceed while a cancel waits for the server and releases the hold once stopped", async () => {
    const cancelGate = deferred<{ released: boolean }>();
    let fetchCalls = 0;
    let firstStarted!: () => void;
    const started = new Promise<void>((resolve) => (firstStarted = resolve));
    const h = await createHarness({
      fetchHandler: async ({ init }) => {
        fetchCalls += 1;
        if (fetchCalls === 1) {
          firstStarted();
          await new Promise<void>((_resolve, reject) => {
            init.signal?.addEventListener("abort", () =>
              reject(Object.assign(new Error("aborted"), { name: "AbortError" })),
            );
          });
        }
        return new Response(null, { status: 200 });
      },
      cancelUpload: async () => cancelGate.promise,
    });
    const first = await h.service.enqueueUpload({
      workspaceId: WS,
      localId: "Demo",
      assetId: ASSET_A,
    });
    const second = await h.service.enqueueUpload({
      workspaceId: WS,
      localId: "Second",
      assetId: ASSET_B,
    });
    expect(first.ok && second.ok).toBe(true);
    await started;
    const cancelPromise = h.service.cancel(first.ok ? first.transferId : "");
    await waitUntil(async () => h.cancelUpload.mock.calls.length === 1);
    // The active attempt has stopped: the item is free, while the record still cancels on the server.
    expect(h.service.isUploading(WS, "Demo", ASSET_A)).toBe(false);
    expect(h.service.transferForAsset(ASSET_A)?.state).toBe("cancelling");
    await waitUntil(async () => h.confirm.mock.calls.length === 1);
    expect(h.confirm).toHaveBeenCalledWith("tok-1", ASSET_B, REVISION);
    await expect(
      h.service.enqueueUpload({ workspaceId: WS, localId: "Demo", assetId: ASSET_A }),
    ).resolves.toEqual({ ok: false, reason: "already-uploading" });
    cancelGate.resolve({ released: true });
    await expect(cancelPromise).resolves.toEqual({ ok: true });
    expect(await h.service.subscribe()).toEqual({ ok: true, transfers: [] });
    const again = await h.service.enqueueUpload({
      workspaceId: WS,
      localId: "Demo",
      assetId: ASSET_A,
    });
    expect(again.ok).toBe(true);
    await waitUntil(async () => {
      const sub = await h.service.subscribe();
      return sub.ok && sub.transfers.length === 0;
    });
    expect(h.confirm).toHaveBeenCalledTimes(2);
  });

  it("drops a record when cancelUpload answers a non-retryable conflict", async () => {
    const failed: PersistedTransfer = {
      transferId: "00000000-0000-4000-8000-000000000073",
      direction: "upload",
      assetId: ASSET_A,
      localId: "Demo",
      workspaceId: WS,
      state: "failed",
      intentKey: "key-old",
      revisionId: "rev-old",
      attempts: 0,
      bytesTotal: null,
      bytesDone: null,
      error: "network",
      missingBytes: null,
      createdAt: 1,
      updatedAt: 1,
    };
    const h = await createHarness({
      initial: { u1: [failed] },
      cancelUpload: async () => {
        throw { kind: "conflict", reason: "bad-request" };
      },
    });
    await expect(h.service.cancel(failed.transferId)).resolves.toEqual({ ok: true });
    expect(await h.service.subscribe()).toEqual({ ok: true, transfers: [] });
    expect(await h.store.load("u1")).toEqual([]);
    expect(h.createIntent).not.toHaveBeenCalled();
  });

  it("backs off retryable cancel failures with a cap instead of retrying every poll", async () => {
    const calls: number[] = [];
    const failed: PersistedTransfer = {
      transferId: "00000000-0000-4000-8000-000000000074",
      direction: "upload",
      assetId: ASSET_A,
      localId: "Demo",
      workspaceId: WS,
      state: "failed",
      intentKey: "key-old",
      revisionId: "rev-old",
      attempts: 0,
      bytesTotal: null,
      bytesDone: null,
      error: "network",
      missingBytes: null,
      createdAt: 1,
      updatedAt: 1,
    };
    const h = await createHarness({
      initial: { u1: [failed] },
      cancelRetryDelaysMs: [20, 40, 60],
      cancelUpload: async () => {
        calls.push(Date.now());
        throw { kind: "network" };
      },
    });
    await expect(h.service.cancel(failed.transferId)).resolves.toEqual({
      ok: false,
      reason: "unknown",
    });
    expect(calls).toHaveLength(1);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(calls).toHaveLength(1);
    await waitUntil(async () => {
      const sub = await h.service.subscribe();
      return sub.ok && sub.transfers.length === 0;
    }, 2_000);
    expect(calls).toHaveLength(4);
    expect(calls[1]! - calls[0]!).toBeGreaterThanOrEqual(15);
    expect(h.createIntent).not.toHaveBeenCalled();
  });

  it("keeps a failed record that was retried while clearFinished awaited the server", async () => {
    const failed: PersistedTransfer = {
      transferId: "00000000-0000-4000-8000-000000000075",
      direction: "upload",
      assetId: ASSET_A,
      localId: "Demo",
      workspaceId: WS,
      state: "failed",
      intentKey: "key-old",
      revisionId: "rev-old",
      attempts: 0,
      bytesTotal: null,
      bytesDone: null,
      error: "network",
      missingBytes: null,
      createdAt: 1,
      updatedAt: 1,
    };
    const gate = deferred<{ released: boolean }>();
    const h = await createHarness({
      online: false,
      initial: { u1: [failed] },
      cancelUpload: async () => gate.promise,
    });
    const clearing = h.service.clearFinished();
    await waitUntil(async () => h.cancelUpload.mock.calls.length === 1);
    await expect(h.service.retry(failed.transferId)).resolves.toEqual({ ok: true });
    gate.resolve({ released: true });
    await expect(clearing).resolves.toEqual({ ok: true });
    expect(await h.service.subscribe()).toMatchObject({
      ok: true,
      transfers: [{ transferId: failed.transferId, state: "queued" }],
    });
  });

  it("re-checks the flag after doCancel awaited the stopped attempt", async () => {
    const abortGate = deferred<void>();
    let aborted!: () => void;
    const abortSeen = new Promise<void>((resolve) => (aborted = resolve));
    let fetchStarted!: () => void;
    const started = new Promise<void>((resolve) => (fetchStarted = resolve));
    const h = await createHarness({
      fetchHandler: async ({ init }) => {
        fetchStarted();
        return await new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener("abort", async () => {
            aborted();
            await abortGate.promise;
            reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
          });
        });
      },
    });
    const result = await h.service.enqueueUpload({
      workspaceId: WS,
      localId: "Demo",
      assetId: ASSET_A,
    });
    const transferId = result.ok ? result.transferId : "";
    await started;
    const cancelling = h.service.cancel(transferId);
    await abortSeen;
    h.setFlag(false);
    h.service.onFlagChanged();
    abortGate.resolve();
    await expect(cancelling).resolves.toEqual({ ok: false, reason: "flag-off" });
    expect(h.cancelUpload).not.toHaveBeenCalled();
    expect((await h.store.load("u1"))[0]?.state).toBe("cancelling");
    h.setFlag(true);
    h.service.onFlagChanged();
    await waitUntil(async () => {
      const sub = await h.service.subscribe();
      return sub.ok && sub.transfers.length === 0;
    });
    expect(h.cancelUpload).toHaveBeenCalledTimes(1);
    expect(h.createIntent).toHaveBeenCalledTimes(1);
  });

  it("cancels before an intent without calling the server or an intent", async () => {
    const shaGate = deferred<string>();
    let shaStarted!: () => void;
    const started = new Promise<void>((resolve) => (shaStarted = resolve));
    const h = await createHarness({
      sha256: async () => {
        shaStarted();
        return shaGate.promise;
      },
    });
    const shaBefore = await h.shaOfAsset(ASSET_A);
    const result = await h.service.enqueueUpload({
      workspaceId: WS,
      localId: "Demo",
      assetId: ASSET_A,
    });
    const transferId = result.ok ? result.transferId : "";
    await started;
    const cancelling = h.service.cancel(transferId);
    shaGate.resolve(shaBefore);
    await expect(cancelling).resolves.toEqual({ ok: true });
    expect(h.createIntent).not.toHaveBeenCalled();
    expect(h.cancelUpload).not.toHaveBeenCalled();
    const sub = await h.service.subscribe();
    expect(sub).toMatchObject({ ok: true, transfers: [] });
    expect(await h.shaOfAsset(ASSET_A)).toBe(shaBefore);
  });

  it("cancels a failed transfer with a revision through cancelUpload", async () => {
    const failed: PersistedTransfer = {
      transferId: "00000000-0000-4000-8000-000000000077",
      direction: "upload",
      assetId: ASSET_A,
      localId: "Demo",
      workspaceId: WS,
      state: "failed",
      intentKey: "key-old",
      revisionId: "rev-old",
      attempts: 3,
      bytesTotal: 12,
      bytesDone: null,
      error: "network",
      missingBytes: null,
      createdAt: 1,
      updatedAt: 1,
    };
    const cancelGate = deferred<{ released: boolean }>();
    const h = await createHarness({
      initial: { u1: [failed] },
      cancelUpload: async () => cancelGate.promise,
    });
    const cancelling = h.service.cancel(failed.transferId);
    await waitUntil(async () => {
      const sub = await h.service.subscribe();
      return sub.ok && sub.transfers[0]?.state === "cancelling";
    });
    cancelGate.resolve({ released: false });
    await expect(cancelling).resolves.toEqual({ ok: true });
    expect(h.cancelUpload).toHaveBeenCalledWith("tok-1", ASSET_A, "rev-old");
    expect(await h.service.subscribe()).toEqual({ ok: true, transfers: [] });
  });

  it("drops a queued transfer with no intent without calling cancelUpload", async () => {
    const queued: PersistedTransfer = {
      transferId: "00000000-0000-4000-8000-000000000078",
      direction: "upload",
      assetId: ASSET_A,
      localId: "Demo",
      workspaceId: WS,
      state: "queued",
      intentKey: null,
      revisionId: null,
      attempts: 0,
      bytesTotal: null,
      bytesDone: null,
      error: null,
      missingBytes: null,
      createdAt: 1,
      updatedAt: 1,
    };
    const h = await createHarness({ online: false, initial: { u1: [queued] } });
    await expect(h.service.cancel(queued.transferId)).resolves.toEqual({ ok: true });
    expect(h.cancelUpload).not.toHaveBeenCalled();
    expect(await h.service.subscribe()).toEqual({ ok: true, transfers: [] });
  });

  it("keeps a cancel whose server call failed in cancelling, never re-queueing an upload", async () => {
    const failed: PersistedTransfer = {
      transferId: "00000000-0000-4000-8000-000000000079",
      direction: "upload",
      assetId: ASSET_A,
      localId: "Demo",
      workspaceId: WS,
      state: "failed",
      intentKey: "key-old",
      revisionId: "rev-old",
      attempts: 0,
      bytesTotal: null,
      bytesDone: null,
      error: "network",
      missingBytes: null,
      createdAt: 1,
      updatedAt: 1,
    };
    const h = await createHarness({
      initial: { u1: [failed] },
      cancelUpload: async () => {
        throw { kind: "network" };
      },
    });
    await expect(h.service.cancel(failed.transferId)).resolves.toEqual({
      ok: false,
      reason: "unknown",
    });
    expect(await h.service.subscribe()).toMatchObject({
      ok: true,
      transfers: [{ transferId: failed.transferId, state: "cancelling" }],
    });
    expect(h.createIntent).not.toHaveBeenCalled();
  });
});

describe("CloudTransferService — restart, offline and auth", () => {
  it("reloads in-flight work as interrupted, keeps queued work and lets it run when online", async () => {
    const inFlight: PersistedTransfer = {
      transferId: "00000000-0000-4000-8000-000000000051",
      direction: "upload",
      assetId: ASSET_A,
      localId: "Demo",
      workspaceId: WS,
      state: "uploading",
      intentKey: "key-a",
      revisionId: REVISION,
      attempts: 1,
      bytesTotal: 12,
      bytesDone: 6,
      error: null,
      missingBytes: null,
      createdAt: 1,
      updatedAt: 1,
    };
    const queued: PersistedTransfer = {
      transferId: "00000000-0000-4000-8000-000000000052",
      direction: "upload",
      assetId: ASSET_B,
      localId: "Second",
      workspaceId: WS,
      state: "queued",
      intentKey: null,
      revisionId: null,
      attempts: 0,
      bytesTotal: null,
      bytesDone: null,
      error: null,
      missingBytes: null,
      createdAt: 2,
      updatedAt: 2,
    };
    const h = await createHarness({
      online: false,
      initial: { u1: [inFlight, queued] },
    });
    const shaA = await h.shaOfAsset(ASSET_A);
    const shaB = await h.shaOfAsset(ASSET_B);
    const loaded = await h.service.subscribe();
    expect(loaded).toMatchObject({
      ok: true,
      transfers: [
        { transferId: inFlight.transferId, state: "interrupted", progress: null },
        { transferId: queued.transferId, state: "queued" },
      ],
    });
    expect(h.createIntent).not.toHaveBeenCalled();
    expect(await h.shaOfAsset(ASSET_A)).toBe(shaA);

    h.setOnline(true);
    await waitUntil(async () => {
      const sub = await h.service.subscribe();
      return (
        sub.ok && sub.transfers.length === 1 && sub.transfers[0]!.transferId === inFlight.transferId
      );
    });
    expect(h.confirm).toHaveBeenCalledWith("tok-1", ASSET_B, REVISION);
    expect(await h.shaOfAsset(ASSET_B)).toBe(shaB);
    expect(await h.shaOfAsset(ASSET_A)).toBe(shaA);
  });

  it("retry of an interrupted transfer confirms first without re-uploading", async () => {
    const interrupted: PersistedTransfer = {
      transferId: "00000000-0000-4000-8000-000000000061",
      direction: "upload",
      assetId: ASSET_A,
      localId: "Demo",
      workspaceId: WS,
      state: "interrupted",
      intentKey: "key-a",
      revisionId: REVISION,
      attempts: 1,
      bytesTotal: 12,
      bytesDone: null,
      error: null,
      missingBytes: null,
      createdAt: 1,
      updatedAt: 1,
    };
    const h = await createHarness({ initial: { u1: [interrupted] } });
    await expect(h.service.retry(interrupted.transferId)).resolves.toEqual({ ok: true });
    await waitUntil(async () => {
      const sub = await h.service.subscribe();
      return sub.ok && sub.transfers.length === 0;
    });
    expect(h.confirm).toHaveBeenCalledWith("tok-1", ASSET_A, REVISION);
    expect(h.createIntent).not.toHaveBeenCalled();
    expect(h.fetchCalls).toHaveLength(0);
  });

  it("pauses the queue offline without spending an attempt and resumes where it was", async () => {
    let fetchStarted!: () => void;
    const started = new Promise<void>((resolve) => (fetchStarted = resolve));
    let call = 0;
    let confirmCalls = 0;
    const h = await createHarness({
      confirm: async () => {
        confirmCalls += 1;
        if (confirmCalls === 1) throw { kind: "conflict", reason: "missing" };
        return {};
      },
      fetchHandler: async ({ init }) => {
        call += 1;
        if (call === 1) {
          fetchStarted();
          await new Promise<void>((_resolve, reject) => {
            init.signal?.addEventListener("abort", () =>
              reject(Object.assign(new Error("aborted"), { name: "AbortError" })),
            );
          });
        }
        return new Response(null, { status: 200 });
      },
    });
    const shaBefore = await h.shaOfAsset(ASSET_A);
    const result = await h.service.enqueueUpload({
      workspaceId: WS,
      localId: "Demo",
      assetId: ASSET_A,
    });
    const transferId = result.ok ? result.transferId : "";
    await started;
    h.setOnline(false);
    await waitUntil(async () => {
      const sub = await h.service.subscribe();
      return sub.ok && sub.transfers[0]?.state === "paused-offline";
    });
    const paused = await h.service.subscribe();
    expect(paused).toMatchObject({
      ok: true,
      transfers: [{ transferId, state: "paused-offline", attempts: 0, error: null }],
    });
    expect(await h.shaOfAsset(ASSET_A)).toBe(shaBefore);
    expect(h.fetchCalls).toHaveLength(1);

    h.setOnline(true);
    await waitUntil(async () => {
      const sub = await h.service.subscribe();
      return sub.ok && sub.transfers.length === 0;
    });
    expect(h.fetchCalls).toHaveLength(2);
    // First confirm reports the missing verification; the second confirms the re-uploaded bytes.
    expect(h.confirm).toHaveBeenCalledTimes(2);
    expect(await h.shaOfAsset(ASSET_A)).toBe(shaBefore);
  });

  it("keeps account stores isolated and pauses the old account on switch", async () => {
    const gate = deferred<void>();
    let fetchStarted!: () => void;
    const started = new Promise<void>((resolve) => (fetchStarted = resolve));
    let failFirst = true;
    const h = await createHarness({
      fetchHandler: async ({ init }) => {
        if (failFirst) {
          failFirst = false;
          fetchStarted();
          await new Promise<void>((resolve, reject) => {
            init.signal?.addEventListener("abort", () =>
              reject(Object.assign(new Error("aborted"), { name: "AbortError" })),
            );
            gate.promise.then(() => resolve());
          });
        }
        return new Response(null, { status: 200 });
      },
    });
    const result = await h.service.enqueueUpload({
      workspaceId: WS,
      localId: "Demo",
      assetId: ASSET_A,
    });
    const transferId = result.ok ? result.transferId : "";
    await started;

    await h.setAccount("u2");
    await waitUntil(async () => (await h.store.load("u1"))[0]?.state === "paused-auth");
    expect(await h.store.load("u2")).toEqual([]);
    expect(await h.service.subscribe()).toEqual({ ok: true, transfers: [] });
    expect(h.createIntent).toHaveBeenCalledTimes(1);

    await h.setAccount("u1");
    await waitUntil(async () => {
      const sub = await h.service.subscribe();
      return sub.ok && sub.transfers.length === 0;
    });
    expect(h.confirm).toHaveBeenCalledWith("tok-u1", ASSET_A, REVISION);
    expect(h.createIntent).toHaveBeenCalledTimes(1);
    expect(h.createIntent.mock.calls.every(([token]) => token === "tok-1")).toBe(true);
    expect(transferId).toBeTruthy();
  });

  it("broadcasts the new account's list when the active account switches", async () => {
    const waiting: PersistedTransfer = {
      transferId: "00000000-0000-4000-8000-000000000077",
      direction: "upload",
      assetId: ASSET_B,
      localId: "Second",
      workspaceId: WS,
      state: "failed",
      intentKey: null,
      revisionId: null,
      attempts: 3,
      bytesTotal: null,
      bytesDone: null,
      error: "network",
      missingBytes: null,
      createdAt: 1,
      updatedAt: 1,
    };
    const h = await createHarness({ account: "u1", initial: { u2: [waiting] } });
    h.onTransfersChanged.mockClear();

    await h.setAccount("u2");

    expect(h.onTransfersChanged).toHaveBeenCalled();
    expect(h.service.snapshot().map((transfer) => transfer.assetId)).toEqual([ASSET_B]);
  });

  it("a 401 pauses every item of the account, and only that account resumes it", async () => {
    let rejectAuth = true;
    const h = await createHarness({
      createIntent: async (_token, input) => {
        if (rejectAuth) throw { kind: "unauthorized" };
        return intentFor(input);
      },
    });
    await h.service.enqueueUpload({ workspaceId: WS, localId: "Demo", assetId: ASSET_A });
    // Wait until the first 401 happened; enqueue a second item so it is paused too.
    await waitUntil(async () => {
      const sub = await h.service.subscribe();
      return sub.ok && sub.transfers[0]?.state === "paused-auth";
    });
    await h.service.enqueueUpload({ workspaceId: WS, localId: "Second", assetId: ASSET_B });
    await waitUntil(async () => {
      const sub = await h.service.subscribe();
      return (
        sub.ok &&
        sub.transfers.length === 2 &&
        sub.transfers.every((t) => t.state === "paused-auth")
      );
    });
    expect(h.fetchCalls).toHaveLength(0);

    await h.setAccount("u2");
    expect(await h.service.subscribe()).toEqual({ ok: true, transfers: [] });
    expect(h.createIntent.mock.calls.some(([token]) => token === "tok-u2")).toBe(false);

    rejectAuth = false;
    await h.setAccount("u1");
    await waitUntil(async () => {
      const sub = await h.service.subscribe();
      return sub.ok && sub.transfers.length === 0;
    });
    expect(h.confirm).toHaveBeenCalledTimes(2);
    expect(h.confirm.mock.calls.every(([token]) => token === "tok-u1")).toBe(true);
  });

  it("stops scheduling while the flag is off, and resumes when it turns back on", async () => {
    const gate = deferred<void>();
    let fetchStarted!: () => void;
    const started = new Promise<void>((resolve) => (fetchStarted = resolve));
    const h = await createHarness({
      fetchHandler: async () => {
        fetchStarted();
        await gate.promise;
        return new Response(null, { status: 200 });
      },
    });
    await h.service.enqueueUpload({ workspaceId: WS, localId: "Demo", assetId: ASSET_A });
    await started;
    h.setFlag(false);
    h.service.onFlagChanged();
    expect(
      await h.service.enqueueUpload({ workspaceId: WS, localId: "Second", assetId: ASSET_B }),
    ).toEqual({ ok: false, reason: "flag-off" });
    gate.resolve();
    // The IPC/subscription refuses while the flag is off, so follow the queue from the store.
    await waitUntil(async () => (await h.store.load("u1"))[0]?.state === "queued");
    expect(h.confirm).not.toHaveBeenCalled();
    h.setFlag(true);
    h.service.onFlagChanged();
    await waitUntil(async () => {
      const sub = await h.service.subscribe();
      return sub.ok && sub.transfers.length === 0;
    });
    expect(h.confirm).toHaveBeenCalledTimes(1);
    const second = await h.service.enqueueUpload({
      workspaceId: WS,
      localId: "Second",
      assetId: ASSET_B,
    });
    expect(second.ok).toBe(true);
    await waitUntil(async () => {
      const sub = await h.service.subscribe();
      return sub.ok && sub.transfers.length === 0;
    });
  });
});

describe("CloudTransferService — retries and finished list", () => {
  it("schedules automatic retries with backoff on a 502 PUT and keeps the source", async () => {
    const h = await createHarness({
      fetchHandler: async () => new Response(null, { status: 502 }),
    });
    const shaBefore = await h.shaOfAsset(ASSET_A);
    const result = await h.service.enqueueUpload({
      workspaceId: WS,
      localId: "Demo",
      assetId: ASSET_A,
    });
    expect(result.ok).toBe(true);
    await waitUntil(async () => {
      const sub = await h.service.subscribe();
      return sub.ok && sub.transfers[0]?.state === "queued" && sub.transfers[0]?.attempts === 1;
    });
    const sub = await h.service.subscribe();
    expect(sub).toMatchObject({
      ok: true,
      transfers: [{ state: "queued", attempts: 1, error: null }],
    });
    expect(await h.shaOfAsset(ASSET_A)).toBe(shaBefore);
  });

  it("clears failed history by releasing revisions and re-checking the active account", async () => {
    const failedRev: PersistedTransfer = {
      transferId: "00000000-0000-4000-8000-000000000084",
      direction: "upload",
      assetId: ASSET_A,
      localId: "Demo",
      workspaceId: WS,
      state: "failed",
      intentKey: "key-old",
      revisionId: "rev-old",
      attempts: 3,
      bytesTotal: null,
      bytesDone: null,
      error: "network",
      missingBytes: null,
      createdAt: 1,
      updatedAt: 1,
    };
    const failedNoRev: PersistedTransfer = {
      transferId: "00000000-0000-4000-8000-000000000085",
      direction: "upload",
      assetId: ASSET_B,
      localId: "Second",
      workspaceId: WS,
      state: "failed",
      intentKey: null,
      revisionId: null,
      attempts: 0,
      bytesTotal: null,
      bytesDone: null,
      error: "evicted",
      missingBytes: null,
      createdAt: 1,
      updatedAt: 1,
    };
    const h = await createHarness({ initial: { u1: [failedRev, failedNoRev] } });
    await expect(h.service.clearFinished()).resolves.toEqual({ ok: true });
    expect(h.cancelUpload).toHaveBeenCalledWith("tok-1", ASSET_A, "rev-old");
    expect(h.cancelUpload).toHaveBeenCalledTimes(1);
    expect(await h.service.subscribe()).toEqual({ ok: true, transfers: [] });
    expect(await h.store.load("u1")).toEqual([]);

    const gate = deferred<{ released: boolean }>();
    const raced = await createHarness({
      initial: { u1: [failedRev] },
      cancelUpload: async () => gate.promise,
    });
    const pending = raced.service.clearFinished();
    await waitUntil(async () => raced.cancelUpload.mock.calls.length === 1);
    await raced.setAccount("u2");
    gate.resolve({ released: true });
    await expect(pending).resolves.toEqual({ ok: false, reason: "signed-out" });
    expect((await raced.store.load("u1")).map((t) => t.transferId)).toEqual([failedRev.transferId]);
  });

  it("logs no raw errors or absolute paths when an attempt throws", async () => {
    const h = await createHarness({
      resolutions: {},
    });
    h.sources.resolve = vi.fn(async () => {
      throw new Error("boom /Users/ana/private.mp4");
    });
    await h.service.enqueueUpload({ workspaceId: WS, localId: "Demo", assetId: ASSET_A });
    await waitUntil(async () => {
      const sub = await h.service.subscribe();
      return sub.ok && sub.transfers[0]?.state === "failed";
    });
    expect(h.logs.length).toBeGreaterThan(0);
    const serialized = JSON.stringify(h.logs);
    expect(serialized).not.toContain("/Users/ana");
    expect(serialized).not.toContain("boom");
    for (const args of h.logs) {
      for (const arg of args) expect(typeof arg).toBe("string");
    }
  });

  it("retries all pending items and clears failed history", async () => {
    const failedA: PersistedTransfer = {
      transferId: "00000000-0000-4000-8000-000000000081",
      direction: "upload",
      assetId: ASSET_A,
      localId: "Demo",
      workspaceId: WS,
      state: "failed",
      intentKey: null,
      revisionId: null,
      attempts: 0,
      bytesTotal: null,
      bytesDone: null,
      error: "network",
      missingBytes: null,
      createdAt: 1,
      updatedAt: 1,
    };
    const failedB: PersistedTransfer = {
      ...failedA,
      transferId: "00000000-0000-4000-8000-000000000082",
      assetId: ASSET_B,
      localId: "Second",
    };
    const h = await createHarness({ initial: { u1: [failedA, failedB] } });
    expect(await h.service.retryAllPending()).toEqual({ ok: true });
    await waitUntil(async () => {
      const sub = await h.service.subscribe();
      return sub.ok && sub.transfers.length === 0;
    });
    expect(h.confirm).toHaveBeenCalledTimes(2);

    const failedC: PersistedTransfer = {
      ...failedA,
      transferId: "00000000-0000-4000-8000-000000000083",
      assetId: ASSET_C,
      localId: "Third",
    };
    const other = await createHarness({ initial: { u1: [failedC] } });
    await expect(other.service.clearFinished()).resolves.toEqual({ ok: true });
    expect(await other.service.subscribe()).toEqual({ ok: true, transfers: [] });
    expect(await other.store.load("u1")).toEqual([]);
  });
});

const ASSET_D = "44444444-4444-4444-8444-444444444444";

function cloudEntry(bytes: Buffer, overrides: Partial<CloudCatalogEntry> = {}): CloudCatalogEntry {
  return {
    assetId: ASSET_D,
    kind: "recording",
    title: "Downloaded clip",
    revisionId: "rev-d",
    contentType: "video/mp4",
    sizeBytes: bytes.length,
    contentSha256: shaOf(bytes),
    durationSeconds: 2,
    hasThumbnail: false,
    derivedFromAssetId: null,
    autoUploadExcluded: false,
    createdAt: 1,
    lastVerifiedAt: 1,
    lastSeenLocalId: null,
    ...overrides,
  };
}

describe("CloudTransferService — download", () => {
  it("refuses enqueue while the flag is off, signed out or with a bad id", async () => {
    const off = await createHarness({ flag: false });
    expect(await off.service.enqueueDownload({ workspaceId: WS, assetId: ASSET_D })).toEqual({
      ok: false,
      reason: "flag-off",
    });
    expect(off.fetchCalls).toHaveLength(0);

    const out = await createHarness({ account: null });
    expect(await out.service.enqueueDownload({ workspaceId: WS, assetId: ASSET_D })).toEqual({
      ok: false,
      reason: "signed-out",
    });

    const bad = await createHarness();
    expect(await bad.service.enqueueDownload({ workspaceId: WS, assetId: "nope" })).toEqual({
      ok: false,
      reason: "invalid-id",
    });
    expect(await bad.service.enqueueDownload({ workspaceId: "", assetId: ASSET_D })).toEqual({
      ok: false,
      reason: "invalid-id",
    });
  });

  it("refuses not-in-cloud, already-local, in-trash and duplicates", async () => {
    const bytes = Buffer.from("download bytes");
    const entry = cloudEntry(bytes);
    const missing = await createHarness({
      downloads: {
        catalogEntry: async () => null,
        location: async () => ({ kind: "cloud" }),
        resolve: async () => ({ kind: "not-in-cloud" }),
        cleanupPart: async () => {},
      },
    });
    expect(await missing.service.enqueueDownload({ workspaceId: WS, assetId: ASSET_D })).toEqual({
      ok: false,
      reason: "not-in-cloud",
    });

    const local = await createHarness({
      downloads: {
        catalogEntry: async () => entry,
        location: async () => ({ kind: "local" }),
        resolve: async () => ({ kind: "already-local" }),
        cleanupPart: async () => {},
      },
    });
    expect(await local.service.enqueueDownload({ workspaceId: WS, assetId: ASSET_D })).toEqual({
      ok: false,
      reason: "already-local",
    });

    const trashed = await createHarness({
      downloads: {
        catalogEntry: async () => entry,
        location: async () => ({ kind: "trashed", entryId: "trash-entry", restorable: true }),
        resolve: async () => ({ kind: "in-trash", entryId: "trash-entry", restorable: true }),
        cleanupPart: async () => {},
      },
    });
    expect(await trashed.service.enqueueDownload({ workspaceId: WS, assetId: ASSET_D })).toEqual({
      ok: false,
      reason: "in-trash",
      entryId: "trash-entry",
    });
    expect(trashed.fetchCalls).toHaveLength(0);

    const offline = await createHarness({
      online: false,
      downloads: {
        catalogEntry: async () => entry,
        location: async () => ({ kind: "cloud" }),
        resolve: async () => ({ kind: "ok", asset: entry, vault: fakeVault() }),
        cleanupPart: async () => {},
      },
    });
    const first = await offline.service.enqueueDownload({ workspaceId: WS, assetId: ASSET_D });
    expect(first.ok).toBe(true);
    expect(await offline.service.enqueueDownload({ workspaceId: WS, assetId: ASSET_D })).toEqual({
      ok: false,
      reason: "already-downloading",
    });
    expect(offline.fetchCalls).toHaveLength(0);
  });

  it("rejects a second download that races admission for the same asset", async () => {
    const bytes = Buffer.from("download bytes");
    const entry = cloudEntry(bytes);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let catalogCalls = 0;
    const h = await createHarness({
      online: false,
      downloads: {
        catalogEntry: async () => {
          catalogCalls += 1;
          await gate;
          return entry;
        },
        location: async () => ({ kind: "cloud" }),
        resolve: async () => ({ kind: "ok", asset: entry, vault: fakeVault() }),
        cleanupPart: async () => {},
      },
    });
    const first = h.service.enqueueDownload({ workspaceId: WS, assetId: ASSET_D });
    const second = h.service.enqueueDownload({ workspaceId: WS, assetId: ASSET_D });
    await waitUntil(() => catalogCalls === 2);
    release();
    const results = await Promise.all([first, second]);
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(
      results.filter((result) => !result.ok && result.reason === "already-downloading"),
    ).toHaveLength(1);
    const listed = await h.service.subscribe();
    expect(listed.ok && listed.transfers.filter((t) => t.assetId === ASSET_D)).toHaveLength(1);
  });

  function fakeVault() {
    return {
      directory: "/tmp/none",
      synced: false,
      stagingDirectory: null,
      materialiseFromCloud: async () => ({ id: "x", filePath: "/tmp/none/x.mp4" }),
    };
  }

  it("downloads a cloud item into the vault and merges the catalog assetId", async () => {
    const bytes = Buffer.from("downloaded video bytes");
    const entry = cloudEntry(bytes);
    const h = await createHarness({
      fetchHandler: async (call) => {
        if (call.url.startsWith("https://download.test/")) {
          return new Response(new Uint8Array(bytes), { status: 200 });
        }
        return new Response(null, { status: 500 });
      },
      downloadUrl: async () => ({
        asset: entry as unknown as DownloadUrlResult["asset"],
        downloadUrl: "https://download.test/clip",
        expiresAt: Date.now() + 60_000,
      }),
      downloads: (dir) =>
        createDownloadSourcePort({
          resolveVault: async () => ({
            kind: "ok",
            vault: new LibraryVault(join(dir, "vault"), WS),
          }),
          catalog: () => ({
            read: async () => [entry],
          }),
        }),
      downloadFs: {
        statfs: async () => ({ bavail: 10_000_000, bsize: 4096 }),
      },
    });
    const queued = await h.service.enqueueDownload({ workspaceId: WS, assetId: ASSET_D });
    expect(queued).toMatchObject({ ok: true });
    await waitUntil(async () => {
      const sub = await h.service.subscribe();
      return sub.ok && sub.transfers.length === 0;
    });
    expect(h.onLibraryChanged).toHaveBeenCalled();
    const file = await readFile(join(h.vault, "Downloaded clip.mp4"));
    expect(file).toEqual(bytes);
    const sidecar = JSON.parse(
      await readFile(join(h.vault, ".kaipu", "Downloaded clip.json"), "utf-8"),
    ) as { assetId: string };
    expect(sidecar.assetId).toBe(ASSET_D);
  });

  it("reloads an interrupted download as interrupted and removes its stale .part", async () => {
    const transferId = "00000000-0000-4000-8000-0000000000d1";
    const stale = {
      transferId,
      direction: "download" as const,
      assetId: ASSET_D,
      localId: null,
      workspaceId: WS,
      state: "downloading" as const,
      intentKey: null,
      revisionId: null,
      attempts: 0,
      bytesTotal: null,
      bytesDone: null,
      error: null,
      missingBytes: null,
      createdAt: 1,
      updatedAt: 1,
    };
    const h = await createHarness({
      initial: { u1: [stale] },
      prepare: async (dir) => {
        const partDir = join(dir, "vault", ".kaipu", "tmp");
        await mkdir(partDir, { recursive: true });
        await writeFile(join(partDir, `${transferId}.part`), "stale partial");
      },
      downloads: (dir) =>
        createDownloadSourcePort({
          resolveVault: async () => ({
            kind: "ok",
            vault: new LibraryVault(join(dir, "vault"), WS),
          }),
          catalog: () => ({ read: async () => [] }),
        }),
    });
    const sub = await h.service.subscribe();
    expect(sub.ok).toBe(true);
    if (sub.ok) expect(sub.transfers[0]?.state).toBe("interrupted");
    await expect(
      readFile(join(h.vault, ".kaipu", "tmp", `${transferId}.part`)),
    ).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("allows a new download after a failed one and refuses an unavailable vault or pending delete", async () => {
    const bytes = Buffer.from("download bytes");
    const entry = cloudEntry(bytes);
    const failed = {
      transferId: "00000000-0000-4000-8000-0000000000d3",
      direction: "download" as const,
      assetId: ASSET_D,
      localId: null,
      workspaceId: WS,
      state: "failed" as const,
      intentKey: null,
      revisionId: null,
      attempts: 0,
      bytesTotal: null,
      bytesDone: null,
      error: "network" as const,
      missingBytes: null,
      createdAt: 1,
      updatedAt: 1,
    };
    const h = await createHarness({
      online: false,
      initial: { u1: [failed] },
      downloads: {
        catalogEntry: async () => entry,
        location: async () => ({ kind: "cloud" }),
        resolve: async () => ({ kind: "ok", asset: entry, vault: fakeVault() }),
        cleanupPart: async () => {},
      },
    });
    expect(await h.service.enqueueDownload({ workspaceId: WS, assetId: ASSET_D })).toMatchObject({
      ok: true,
    });

    const noVault = await createHarness({
      downloads: {
        catalogEntry: async () => entry,
        location: async () => ({ kind: "no-vault" }),
        resolve: async () => ({ kind: "vault-unavailable" }),
        cleanupPart: async () => {},
      },
    });
    expect(await noVault.service.enqueueDownload({ workspaceId: WS, assetId: ASSET_D })).toEqual({
      ok: false,
      reason: "workspace-unavailable",
    });

    const pendingDelete = await createHarness({
      downloads: {
        catalogEntry: async () => entry,
        location: async () => ({
          kind: "trashed",
          entryId: "trash-entry",
          restorable: false,
        }),
        resolve: async () => ({
          kind: "in-trash",
          entryId: "trash-entry",
          restorable: false,
        }),
        cleanupPart: async () => {},
      },
    });
    expect(
      await pendingDelete.service.enqueueDownload({ workspaceId: WS, assetId: ASSET_D }),
    ).toEqual({ ok: false, reason: "in-trash" });
  });

  it("persists cancellation of a stored upload while the flag is off", async () => {
    const upload = {
      transferId: "00000000-0000-4000-8000-0000000000d5",
      direction: "upload" as const,
      assetId: ASSET_A,
      localId: "Demo",
      workspaceId: WS,
      state: "queued" as const,
      intentKey: null,
      revisionId: null,
      attempts: 0,
      bytesTotal: null,
      bytesDone: null,
      error: null,
      missingBytes: null,
      createdAt: 1,
      updatedAt: 1,
    };
    const h = await createHarness({ flag: false, initial: { u1: [upload] } });
    expect(await h.service.cancelUploadForAsset(WS, "Demo", ASSET_A)).toBe(true);
    expect(await h.store.load("u1")).toEqual([]);
    h.setFlag(true);
    h.service.onFlagChanged();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(h.createIntent).not.toHaveBeenCalled();
  });

  it("clears a held queued upload while the flag is off", async () => {
    const upload = {
      transferId: "00000000-0000-4000-8000-0000000000d4",
      direction: "upload" as const,
      assetId: ASSET_A,
      localId: "Demo",
      workspaceId: WS,
      state: "queued" as const,
      intentKey: null,
      revisionId: null,
      attempts: 0,
      bytesTotal: null,
      bytesDone: null,
      error: null,
      missingBytes: null,
      createdAt: 1,
      updatedAt: 1,
    };
    const h = await createHarness({ online: false, initial: { u1: [upload] } });
    expect(h.service.isUploading(WS, "Demo", ASSET_A)).toBe(true);
    h.setFlag(false);
    h.service.onFlagChanged();
    expect(await h.service.cancelUploadForAsset(WS, "Demo", ASSET_A)).toBe(true);
    h.setFlag(true);
    h.service.onFlagChanged();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(h.createIntent).not.toHaveBeenCalled();
    expect(h.service.isUploading(WS, "Demo", ASSET_A)).toBe(false);
  });

  it("cancels every upload holding an item before it moves to Trash", async () => {
    const upload = {
      transferId: "00000000-0000-4000-8000-0000000000d2",
      direction: "upload" as const,
      assetId: ASSET_A,
      localId: "Demo",
      workspaceId: WS,
      state: "queued" as const,
      intentKey: null,
      revisionId: null,
      attempts: 0,
      bytesTotal: null,
      bytesDone: null,
      error: null,
      missingBytes: null,
      createdAt: 1,
      updatedAt: 1,
    };
    const h = await createHarness({ online: false, initial: { u1: [upload] } });
    expect(h.service.isUploading(WS, "Demo", ASSET_A)).toBe(true);
    await expect(h.service.cancelUploadForAsset(WS, "Demo", ASSET_A)).resolves.toBe(true);
    expect(h.service.isUploading(WS, "Demo", ASSET_A)).toBe(false);
    expect(await h.service.subscribe()).toEqual({ ok: true, transfers: [] });
  });
});

describe("CloudTransferService — one queue per server", () => {
  const folders: string[] = [];
  afterEach(async () => {
    // A queue can still be writing as its folder goes, so the removal retries.
    const options = { recursive: true, force: true, maxRetries: 10, retryDelay: 20 };
    await Promise.all(folders.splice(0).map((f) => rm(f, options)));
  });
  const serverFolder = async () => {
    const folder = await mkdtemp(join(tmpdir(), "kaipu-server-queue-"));
    folders.push(folder);
    return folder;
  };

  it("an upload queued on one server waits while another is active and resumes on return", async () => {
    const serverA = await serverFolder();
    const serverB = await serverFolder();
    const onA = await createHarness({ userDataDir: serverA, online: false });
    expect(
      await onA.service.enqueueUpload({ workspaceId: WS, localId: "Demo", assetId: ASSET_A }),
    ).toMatchObject({ ok: true });
    await waitUntil(() => countQueuedUploads(serverA) === 1);
    await harnesses.pop()!.dispose();
    const queueFile = join(serverA, "cloud-transfers", "u1.json");
    const waiting = await readFile(queueFile, "utf-8");

    const onB = await createHarness({ userDataDir: serverB, account: "u-on-b" });
    expect(await onB.service.subscribe()).toEqual({ ok: true, transfers: [] });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(onB.createIntent).not.toHaveBeenCalled();
    expect(onB.fetchCalls).toEqual([]);
    expect(await readFile(queueFile, "utf-8")).toBe(waiting);
    expect(countQueuedUploads(serverA)).toBe(1);
    await harnesses.pop()!.dispose();

    const backOnA = await createHarness({ userDataDir: serverA });
    await waitUntil(() => backOnA.confirm.mock.calls.length === 1);
    expect(backOnA.createIntent).toHaveBeenCalledWith(
      "tok-1",
      expect.objectContaining({ assetId: ASSET_A }),
    );
    await waitUntil(() => countQueuedUploads(serverA) === 0);
  });
});
