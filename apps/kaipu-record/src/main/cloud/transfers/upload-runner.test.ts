import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { PassThrough, Readable } from "node:stream";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CreateUploadIntent } from "@kaipu/domain/schemas";
import type { StorageUsage } from "@shared/types/cloud-storage";
import type { UploadIntentResult, UploadTicket } from "./cloud-assets-client";
import {
  DEFAULT_UPLOAD_RESPONSE_TIMEOUT_MS,
  runUploadAttempt,
  type UploadAttemptHooks,
  type UploadRunnerDeps,
  type UploadSource,
} from "./upload-runner";

const ASSET_ID = "11111111-1111-4111-8111-111111111111";
const REVISION_ID = "rev-1";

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

const ticketFor = (input: CreateUploadIntent, n = 1): UploadTicket => ({
  url: `https://upload.test/main-${n}`,
  headers: {
    "content-type": input.contentType,
    "content-length": String(input.sizeBytes),
    "if-none-match": "*",
    "x-amz-checksum-sha256": input.contentSha256,
  },
  expiresAt: 1,
  thumbnail: input.thumbnail
    ? {
        url: `https://upload.test/thumb-${n}`,
        headers: {
          "content-type": "image/jpeg",
          "content-length": String(input.thumbnail.sizeBytes),
        },
      }
    : null,
});

const intentFor = (input: CreateUploadIntent, n = 1): UploadIntentResult => ({
  asset: {
    assetId: input.assetId,
    kind: input.kind,
    title: input.title,
    currentRevisionId: REVISION_ID,
    contentType: input.contentType,
    sizeBytes: input.sizeBytes,
    contentSha256: input.contentSha256,
    durationSeconds: input.durationSeconds,
    hasThumbnail: input.thumbnail !== null,
    derivedFromAssetId: null,
    autoUploadExcluded: false,
    createdAt: 1,
    updatedAt: 1,
  },
  revisionId: REVISION_ID,
  status: "reserved",
  ticket: ticketFor(input, n),
});

interface CapturedCall {
  url: string;
  init: RequestInit & { duplex?: string };
  body: Buffer | null;
}

function makeFetch(
  handler?: (
    url: string,
    init: RequestInit,
    call: number,
    body: Buffer | null,
  ) => Response | Promise<Response>,
) {
  const calls: CapturedCall[] = [];
  const fetchFn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const body =
      init?.body instanceof Uint8Array
        ? Buffer.from(init.body)
        : init?.body
          ? Buffer.from(await new Response(init.body as BodyInit).arrayBuffer())
          : null;
    const call = {
      url: String(input),
      init: (init ?? {}) as CapturedCall["init"],
      body,
    };
    calls.push(call);
    return handler
      ? handler(call.url, call.init, calls.length, body)
      : new Response(null, { status: 200 });
  });
  return { fetch: fetchFn as unknown as typeof fetch, calls };
}

function makeHooks() {
  const controller = new AbortController();
  const log: string[] = [];
  const progress: number[] = [];
  const revisionIds: Array<string | null> = [];
  const seen: { intentKey: string | null; revisionId: string | null; uploading: number | null } = {
    intentKey: null,
    revisionId: null,
    uploading: null,
  };
  let cancelled = false;
  const hooks: UploadAttemptHooks = {
    setPreparing: () => {
      log.push("preparing");
    },
    setIntentKey: (key) => {
      log.push("intent-key");
      seen.intentKey = key;
    },
    setRevisionId: (revisionId) => {
      log.push("revision-id");
      seen.revisionId = revisionId;
      revisionIds.push(revisionId);
    },
    setUploading: (total) => {
      log.push("uploading");
      seen.uploading = total;
    },
    setProgress: (sent) => {
      progress.push(sent);
    },
    setVerifying: () => {
      log.push("verifying");
    },
    isCancelRequested: () => cancelled,
    signal: controller.signal,
  };
  return Object.assign(hooks, {
    log,
    progress,
    seen,
    revisionIds,
    controller,
    cancel: () => {
      cancelled = true;
    },
  });
}

describe("runUploadAttempt", () => {
  let dir: string;
  let mediaPath: string;
  let thumbPath: string;
  let mediaBytes: Buffer;
  let thumbBytes: Buffer;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "kaipu-upload-runner-"));
    mediaBytes = Buffer.from("hello video bytes");
    thumbBytes = Buffer.from("thumb");
    mediaPath = join(dir, "Demo.mp4");
    thumbPath = join(dir, "Demo.jpg");
    await writeFile(mediaPath, mediaBytes);
    await writeFile(thumbPath, thumbBytes);
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const source = (overrides: Partial<UploadSource> = {}): UploadSource => ({
    workspaceId: "ws1",
    assetId: ASSET_ID,
    localId: "Demo",
    kind: "recording",
    title: "Demo take",
    durationSeconds: 12.7,
    derivedFromAssetId: null,
    filePath: mediaPath,
    thumbnailPath: thumbPath,
    ...overrides,
  });

  function setup(overrides: Partial<UploadRunnerDeps> = {}) {
    const hooks = makeHooks();
    const createIntentCalls: Array<{ input: CreateUploadIntent; hookKey: string | null }> = [];
    const createIntent =
      overrides.createIntent ??
      vi.fn(async (input: CreateUploadIntent) => {
        createIntentCalls.push({ input, hookKey: hooks.seen.intentKey });
        return intentFor(input);
      });
    const confirm = overrides.confirm ?? vi.fn(async () => ({}));
    const fetchState = makeFetch();
    const deps: UploadRunnerDeps = {
      resolveSource: async () => ({ kind: "ok", source: source() }),
      fetchUsage: async () => usage(),
      createIntent,
      confirm,
      fetch: fetchState.fetch,
      now: () => 1_000,
      progressThrottleMs: 0,
      ...overrides,
    };
    return { hooks, deps, createIntent, confirm, fetchState, createIntentCalls };
  }

  const run = (deps: UploadRunnerDeps, hooks: UploadAttemptHooks, input = {}) =>
    runUploadAttempt(
      {
        transferId: "t1",
        workspaceId: "ws1",
        assetId: ASSET_ID,
        intentKey: null,
        revisionId: null,
        ...input,
      },
      hooks,
      deps,
    );

  it("streams the media and thumbnail with the ticket headers verbatim, then confirms", async () => {
    const { hooks, deps, fetchState, createIntentCalls, confirm } = setup();
    const sha = createHash("sha256").update(mediaBytes).digest("base64");
    const expectedThumbSha = createHash("sha256").update(thumbBytes).digest("base64");
    const result = await run(deps, hooks);
    expect(result).toEqual({ kind: "done" });

    expect(createIntentCalls).toHaveLength(1);
    const call = createIntentCalls[0]!;
    expect(call.input).toEqual({
      assetId: ASSET_ID,
      intentKey: expect.any(String),
      kind: "recording",
      title: "Demo take",
      contentType: "video/mp4",
      sizeBytes: mediaBytes.length,
      contentSha256: sha,
      durationSeconds: 12,
      derivedFromAssetId: null,
      thumbnail: { sizeBytes: thumbBytes.length, contentSha256: expectedThumbSha },
    });
    // The intent key was persisted through the hook before the intent request.
    expect(call.hookKey).toBe(call.input.intentKey);
    expect(hooks.seen.revisionId).toBe(REVISION_ID);

    expect(fetchState.calls).toHaveLength(2);
    const [main, thumb] = fetchState.calls;
    expect(main!.url).toBe("https://upload.test/main-1");
    expect(main!.body).toEqual(mediaBytes);
    expect(main!.init.headers).toEqual(intentFor(call.input).ticket!.headers);
    expect(main!.init.duplex).toBe("half");
    expect(thumb!.url).toBe("https://upload.test/thumb-1");
    expect(thumb!.body).toEqual(thumbBytes);
    expect(thumb!.init.headers).toEqual(intentFor(call.input).ticket!.thumbnail!.headers);
    expect(confirm).toHaveBeenCalledWith(ASSET_ID, REVISION_ID);
    expect(hooks.seen.uploading).toBe(mediaBytes.length + thumbBytes.length);
    expect(hooks.log).toEqual(
      expect.arrayContaining(["preparing", "intent-key", "uploading", "verifying"]),
    );
    expect(hooks.progress.at(-1)).toBe(mediaBytes.length + thumbBytes.length);
    // The source is untouched.
    expect(await readFile(mediaPath)).toEqual(mediaBytes);
    expect(await readFile(thumbPath)).toEqual(thumbBytes);
  });

  it("uploads a screenshot with no separate thumbnail and clamps long titles", async () => {
    const screenshotPath = join(dir, "Shot.png");
    await writeFile(screenshotPath, mediaBytes);
    const { hooks, deps, fetchState, createIntentCalls } = setup({
      resolveSource: async () => ({
        kind: "ok",
        source: source({
          kind: "screenshot",
          title: "x".repeat(600),
          filePath: screenshotPath,
          thumbnailPath: null,
        }),
      }),
    });
    expect(await run(deps, hooks)).toEqual({ kind: "done" });
    expect(createIntentCalls[0]!.input).toMatchObject({
      kind: "screenshot",
      contentType: "image/png",
      thumbnail: null,
      title: "x".repeat(500),
    });
    expect(fetchState.calls).toHaveLength(1);
  });

  it("skips a thumbnail larger than 512 KB", async () => {
    const bigThumb = Buffer.alloc(512_001, 1);
    await writeFile(thumbPath, bigThumb);
    const { hooks, deps, fetchState, createIntentCalls } = setup();
    expect(await run(deps, hooks)).toEqual({ kind: "done" });
    expect(createIntentCalls[0]!.input.thumbnail).toBeNull();
    expect(fetchState.calls).toHaveLength(1);
  });

  it("uploads to a server with no cap, however much is already used", async () => {
    const uncapped = setup({
      fetchUsage: async () =>
        usage({ capacityBytes: null, availableBytes: null, usedBytes: 900_000_000_000 }),
    });
    await expect(run(uncapped.deps, uncapped.hooks)).resolves.toEqual({ kind: "done" });
    expect(uncapped.createIntent).toHaveBeenCalledOnce();
  });

  it("refuses an upload against a cap of zero", async () => {
    const zero = setup({
      fetchUsage: async () => usage({ capacityBytes: 0, availableBytes: 0 }),
    });
    await expect(run(zero.deps, zero.hooks)).resolves.toEqual({
      kind: "failed",
      error: "quota-exceeded",
      retryable: false,
      missingBytes: mediaBytes.length + thumbBytes.length,
    });
    expect(zero.createIntent).not.toHaveBeenCalled();
  });

  it("pre-check blocks quota, disabled uploads and no cloud access without an intent", async () => {
    const quota = setup({
      fetchUsage: async () => usage({ availableBytes: 5 }),
    });
    await expect(run(quota.deps, quota.hooks)).resolves.toEqual({
      kind: "failed",
      error: "quota-exceeded",
      retryable: false,
      missingBytes: mediaBytes.length + thumbBytes.length - 5,
    });
    expect(quota.createIntent).not.toHaveBeenCalled();
    expect(quota.fetchState.calls).toHaveLength(0);

    const paused = setup({ fetchUsage: async () => usage({ uploadsEnabled: false }) });
    await expect(run(paused.deps, paused.hooks)).resolves.toEqual({
      kind: "failed",
      error: "uploads-paused",
      retryable: false,
    });
    expect(paused.createIntent).not.toHaveBeenCalled();

    const noAccess = setup({ fetchUsage: async () => usage({ cloudUploads: false }) });
    await expect(run(noAccess.deps, noAccess.hooks)).resolves.toEqual({
      kind: "failed",
      error: "not-available",
      retryable: false,
    });
    expect(noAccess.createIntent).not.toHaveBeenCalled();
  });

  it("rejects files over the per-kind cap before hashing or any request", async () => {
    const sha256 = vi.fn(async () => "never");
    const { hooks, deps, createIntent, fetchState } = setup({
      resolveSource: async () => ({
        kind: "ok",
        source: source({ kind: "screenshot", thumbnailPath: null }),
      }),
      fs: {
        stat: async () => ({ size: 25_000_001 }),
        readFile: async () => Buffer.alloc(0),
        createReadStream: () => {
          throw new Error("should not stream");
        },
      },
      sha256,
    });
    await expect(run(deps, hooks)).resolves.toEqual({
      kind: "failed",
      error: "file-too-large",
      retryable: false,
    });
    expect(sha256).not.toHaveBeenCalled();
    expect(createIntent).not.toHaveBeenCalled();
    expect(fetchState.calls).toHaveLength(0);
  });

  it.each([
    ["evicted", { error: "evicted", retryable: false }],
    ["gif", { error: "gif", retryable: false }],
    ["metadata-issue", { error: "metadata-issue", retryable: false }],
    ["workspace-unavailable", { error: "workspace-unavailable", retryable: true }],
    ["local-only", { error: "local-only", retryable: false }],
    ["still-copying", { error: "still-copying", retryable: true }],
    ["not-found", { error: "file-missing", retryable: false }],
  ] as const)(
    "fails with its own reason for %s before touching bytes or the network",
    async (kind, expected) => {
      const stat = vi.fn();
      const sha256 = vi.fn();
      const { hooks, deps, createIntent, fetchState } = setup({
        resolveSource: async () => ({ kind }) as never,
        fs: {
          stat,
          readFile: async () => Buffer.alloc(0),
          createReadStream: () => {
            throw new Error("no");
          },
        },
        sha256,
      });
      await expect(run(deps, hooks)).resolves.toEqual({ kind: "failed", ...expected });
      expect(stat).not.toHaveBeenCalled();
      expect(sha256).not.toHaveBeenCalled();
      expect(createIntent).not.toHaveBeenCalled();
      expect(fetchState.calls).toHaveLength(0);
    },
  );

  it("mints a new intent key when the server says intent-expired", async () => {
    const createIntentCalls: string[] = [];
    let count = 0;
    const createIntent = vi.fn(async (input: CreateUploadIntent) => {
      createIntentCalls.push(input.intentKey);
      count += 1;
      if (count === 1) throw { kind: "intent-expired" };
      return intentFor(input, count);
    });
    const { hooks, deps, fetchState } = setup({ createIntent });
    expect(await run(deps, hooks)).toEqual({ kind: "done" });
    expect(createIntentCalls).toHaveLength(2);
    expect(createIntentCalls[0]).not.toBe(createIntentCalls[1]);
    expect(hooks.seen.intentKey).toBe(createIntentCalls[1]);
    expect(fetchState.calls[0]!.url).toBe("https://upload.test/main-2");
  });

  it("treats a ready intent as success without uploading (two Macs, same item)", async () => {
    const createIntent = vi.fn(async (input: CreateUploadIntent) => ({
      ...intentFor(input),
      status: "ready" as const,
      ticket: null,
    }));
    const { hooks, deps, fetchState, confirm } = setup({ createIntent });
    await expect(run(deps, hooks)).resolves.toEqual({ kind: "done" });
    expect(fetchState.calls).toHaveLength(0);
    expect(confirm).not.toHaveBeenCalled();
  });

  it("renews an expired PUT ticket (403) with the same intent key", async () => {
    const keys: string[] = [];
    let intentCount = 0;
    const createIntent = vi.fn(async (input: CreateUploadIntent) => {
      keys.push(input.intentKey);
      intentCount += 1;
      return intentFor(input, intentCount);
    });
    const { hooks, deps } = setup({
      createIntent,
      fetch: makeFetch(
        (_url, _init, call) => new Response(null, { status: call === 1 ? 403 : 200 }),
      ).fetch,
    });
    expect(await run(deps, hooks)).toEqual({ kind: "done" });
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1]);
  });

  it("fails a 502 PUT without confirming", async () => {
    const { hooks, deps, confirm } = setup({
      fetch: makeFetch(() => new Response(null, { status: 502 })).fetch,
    });
    await expect(run(deps, hooks)).resolves.toEqual({
      kind: "failed",
      error: "network",
      retryable: true,
    });
    expect(confirm).not.toHaveBeenCalled();
  });

  it("retries by confirming first: a ready revision finishes without reading the local file", async () => {
    const resolveSource = vi.fn(async () => ({ kind: "ok" as const, source: source() }));
    const progress = makeHooks();
    const confirm = vi.fn(async () => ({}));
    const { deps, createIntent, fetchState } = setup({
      resolveSource,
      confirm,
      createIntent: vi.fn(),
    });
    await expect(
      run(deps, progress, { intentKey: "key-1", revisionId: REVISION_ID }),
    ).resolves.toEqual({ kind: "done" });
    expect(confirm).toHaveBeenCalledWith(ASSET_ID, REVISION_ID);
    expect(resolveSource).not.toHaveBeenCalled();
    expect(createIntent).not.toHaveBeenCalled();
    expect(fetchState.calls).toHaveLength(0);
  });

  it("re-requests a ticket with the same key when confirm verifies missing (after restart)", async () => {
    const { hooks, deps, fetchState, createIntent } = setup();
    const confirm = vi
      .fn()
      .mockRejectedValueOnce({ kind: "conflict", reason: "missing" })
      .mockResolvedValue({});
    const withConfirm = { ...deps, confirm };
    expect(await run(withConfirm, hooks, { intentKey: "key-1", revisionId: REVISION_ID })).toEqual({
      kind: "done",
    });
    expect(createIntent).toHaveBeenCalledWith(expect.objectContaining({ intentKey: "key-1" }));
    expect(fetchState.calls).toHaveLength(2);
    expect(confirm).toHaveBeenCalledTimes(2);
  });

  it("fails with a typed error when confirm rejects a non-missing verification", async () => {
    const confirm = vi.fn().mockRejectedValue({ kind: "conflict", reason: "checksum" });
    const { hooks, deps } = setup({ confirm });
    await expect(
      run(deps, hooks, { intentKey: "key-1", revisionId: REVISION_ID }),
    ).resolves.toEqual({ kind: "failed", error: "conflict", retryable: false });
  });

  it("clears an expired/unknown revision (confirm 404) and gets a new intent key", async () => {
    const createIntentCalls: string[] = [];
    const createIntent = vi.fn(async (input: CreateUploadIntent) => {
      createIntentCalls.push(input.intentKey);
      return { ...intentFor(input, 2), revisionId: "rev-new" };
    });
    const confirm = vi.fn().mockRejectedValueOnce({ kind: "not-available" }).mockResolvedValue({});
    const { hooks, deps, fetchState } = setup({ confirm, createIntent });
    const result = await run(deps, hooks, { intentKey: "key-old", revisionId: "rev-old" });
    expect(result).toEqual({ kind: "done" });
    expect(confirm).toHaveBeenCalledWith(ASSET_ID, "rev-old");
    expect(confirm).toHaveBeenCalledWith(ASSET_ID, "rev-new");
    expect(createIntentCalls).toHaveLength(1);
    expect(createIntentCalls[0]).not.toBe("key-old");
    expect(hooks.revisionIds).toContain(null);
    expect(hooks.revisionIds.at(-1)).toBe("rev-new");
    expect(fetchState.calls).toHaveLength(2);
  });

  it("renews the ticket and uploads only the thumbnail when confirm reports thumbnail", async () => {
    const keys: string[] = [];
    let intents = 0;
    const createIntent = vi.fn(async (input: CreateUploadIntent) => {
      keys.push(input.intentKey);
      intents += 1;
      return intentFor(input, intents);
    });
    const confirm = vi
      .fn()
      .mockRejectedValueOnce({ kind: "conflict", reason: "thumbnail" })
      .mockResolvedValue({});
    const { hooks, deps, fetchState } = setup({ confirm, createIntent });
    const result = await run(deps, hooks, { intentKey: "key-thumb", revisionId: REVISION_ID });
    expect(result).toEqual({ kind: "done" });
    expect(keys).toEqual(["key-thumb"]);
    expect(fetchState.calls.map((c) => c.url)).toEqual(["https://upload.test/thumb-1"]);
    expect(confirm).toHaveBeenCalledTimes(2);
  });

  it("resets mediaAlreadyReady when ensureTicket mints a new key", async () => {
    const keys: string[] = [];
    let createCalls = 0;
    const createIntent = vi.fn(async (input: CreateUploadIntent) => {
      keys.push(input.intentKey);
      createCalls += 1;
      if (createCalls === 1) throw { kind: "intent-expired" };
      return { ...intentFor(input, 2), revisionId: "rev-new" };
    });
    const confirm = vi
      .fn()
      .mockRejectedValueOnce({ kind: "conflict", reason: "thumbnail" })
      .mockResolvedValue({});
    const { hooks, deps, fetchState } = setup({ confirm, createIntent });
    const result = await run(deps, hooks, { intentKey: "key-old", revisionId: "rev-old" });
    expect(result).toEqual({ kind: "done" });
    expect(keys).toHaveLength(2);
    expect(keys[0]).not.toBe(keys[1]);
    expect(fetchState.calls.map((c) => c.url)).toEqual([
      "https://upload.test/main-2",
      "https://upload.test/thumb-2",
    ]);
  });

  it("renews the ticket and re-uploads the thumbnail when the final confirm reports thumbnail", async () => {
    const keys: string[] = [];
    let intents = 0;
    const createIntent = vi.fn(async (input: CreateUploadIntent) => {
      keys.push(input.intentKey);
      intents += 1;
      return intentFor(input, intents);
    });
    let confirmCalls = 0;
    const confirm = vi.fn(async () => {
      confirmCalls += 1;
      if (confirmCalls === 1) throw { kind: "conflict", reason: "thumbnail" };
      return {};
    });
    const { hooks, deps, fetchState } = setup({ confirm, createIntent });
    await expect(run(deps, hooks)).resolves.toEqual({ kind: "done" });
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1]);
    expect(fetchState.calls.map((c) => c.url)).toEqual([
      "https://upload.test/main-1",
      "https://upload.test/thumb-1",
      "https://upload.test/thumb-2",
    ]);
    expect(confirm).toHaveBeenCalledTimes(2);
  });

  it("cancels before an intent without creating one or touching the source", async () => {
    const shaBefore = createHash("sha256").update(mediaBytes).digest("base64");
    const { hooks, deps, createIntent, fetchState } = setup({
      sha256: async () => {
        hooks.cancel();
        return shaBefore;
      },
    });
    await expect(run(deps, hooks)).resolves.toEqual({ kind: "cancelled" });
    expect(createIntent).not.toHaveBeenCalled();
    expect(fetchState.calls).toHaveLength(0);
    expect(
      createHash("sha256")
        .update(await readFile(mediaPath))
        .digest("base64"),
    ).toBe(shaBefore);
  });

  it("aborts an in-flight PUT on cancel and leaves the source byte-identical", async () => {
    const shaBefore = createHash("sha256").update(mediaBytes).digest("base64");
    let started!: () => void;
    const putStarted = new Promise<void>((resolve) => (started = resolve));
    const fetchFn = vi.fn((_url: RequestInfo | URL, init?: RequestInit) => {
      started();
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
        });
      });
    });
    const { hooks, deps, confirm } = setup({
      fetch: fetchFn as unknown as typeof fetch,
    });
    const pending = run(deps, hooks);
    await putStarted;
    hooks.cancel();
    hooks.controller.abort();
    await expect(pending).resolves.toEqual({ kind: "cancelled" });
    expect(confirm).not.toHaveBeenCalled();
    expect(
      createHash("sha256")
        .update(await readFile(mediaPath))
        .digest("base64"),
    ).toBe(shaBefore);
  });

  it("bounds a stalled media PUT as retryable and never reports offline or cancelled", async () => {
    const sourceStream = new Readable({ read() {} });
    const seen: { signal: AbortSignal | null } = { signal: null };
    const timers: ReturnType<typeof setTimeout>[] = [];
    const { hooks, deps } = setup({
      stallTimeoutMs: 20,
      responseTimeoutMs: 500,
      isOnline: () => false,
      resolveSource: async () => ({
        kind: "ok",
        source: source({ thumbnailPath: null }),
      }),
      fs: {
        stat: async () => ({ size: mediaBytes.length }),
        readFile: async () => thumbBytes,
        createReadStream: () => sourceStream,
      },
      fetch: vi.fn((_url: RequestInfo | URL, init?: RequestInit) => {
        seen.signal = init?.signal ?? null;
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(Object.assign(new Error("aborted"), { name: "AbortError" })),
          );
          timers.push(setTimeout(() => reject(new Error("no stall watchdog")), 180));
        });
      }) as unknown as typeof fetch,
    });
    try {
      await expect(run(deps, hooks)).resolves.toEqual({
        kind: "failed",
        error: "network",
        retryable: true,
      });
      expect(seen.signal?.aborted).toBe(true);
      expect(hooks.signal.aborted).toBe(false);
      expect(sourceStream.destroyed).toBe(true);
    } finally {
      for (const timer of timers) clearTimeout(timer);
      sourceStream.destroy();
    }
  });

  it("bounds waiting for the response after the body is sent", async () => {
    const delays: number[] = [];
    const timers = {
      setTimeout: (callback: () => void, ms: number) => {
        delays.push(ms);
        return setTimeout(callback, ms);
      },
      clearTimeout: (handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>),
    };
    const fallback: ReturnType<typeof setTimeout>[] = [];
    const { hooks, deps } = setup({
      stallTimeoutMs: 500,
      responseTimeoutMs: 20,
      timers,
      isOnline: () => false,
      resolveSource: async () => ({
        kind: "ok",
        source: source({ thumbnailPath: null }),
      }),
      fs: {
        stat: async () => ({ size: mediaBytes.length }),
        readFile: async () => thumbBytes,
        createReadStream: () => Readable.from([mediaBytes]),
      },
      fetch: vi.fn((_url: RequestInfo | URL, init?: RequestInit) => {
        if (init?.body) void new Response(init.body as BodyInit).arrayBuffer();
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(Object.assign(new Error("aborted"), { name: "AbortError" })),
          );
          fallback.push(setTimeout(() => reject(new Error("hung response")), 180));
        });
      }) as unknown as typeof fetch,
    });
    try {
      await expect(run(deps, hooks)).resolves.toEqual({
        kind: "failed",
        error: "network",
        retryable: true,
      });
      expect(delays).toContain(20);
    } finally {
      for (const timer of fallback) clearTimeout(timer);
    }
  });

  it("bounds a stalled thumbnail PUT", async () => {
    const fallback: ReturnType<typeof setTimeout>[] = [];
    const { hooks, deps } = setup({
      stallTimeoutMs: 500,
      responseTimeoutMs: 20,
      isOnline: () => false,
      fetch: vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
        if (String(url).includes("/main")) {
          if (init?.body) await new Response(init.body as BodyInit).arrayBuffer();
          return new Response(null, { status: 200 });
        }
        return await new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(Object.assign(new Error("aborted"), { name: "AbortError" })),
          );
          fallback.push(setTimeout(() => reject(new Error("hung thumbnail")), 180));
        });
      }) as unknown as typeof fetch,
    });
    try {
      await expect(run(deps, hooks)).resolves.toEqual({
        kind: "failed",
        error: "network",
        retryable: true,
      });
    } finally {
      for (const timer of fallback) clearTimeout(timer);
    }
  });

  it("does not impose a total timeout while progress keeps arriving", async () => {
    const chunks = [0, 1, 2, 3].map((index) => Buffer.from(`chunk-${index}`));
    let index = 0;
    let scheduled = false;
    const stream = new Readable({
      read() {
        if (scheduled) return;
        if (index >= chunks.length) {
          this.push(null);
          return;
        }
        const chunk = chunks[index++]!;
        scheduled = true;
        setTimeout(() => {
          scheduled = false;
          this.push(chunk);
        }, 15);
      },
    });
    const { hooks, deps } = setup({
      stallTimeoutMs: 25,
      responseTimeoutMs: 100,
      resolveSource: async () => ({
        kind: "ok",
        source: source({ thumbnailPath: null }),
      }),
      fs: {
        stat: async () => ({ size: mediaBytes.length }),
        readFile: async () => thumbBytes,
        createReadStream: () => stream,
      },
    });
    await expect(run(deps, hooks)).resolves.toEqual({ kind: "done" });
  });

  it("destroys the source stream on an early non-2xx response", async () => {
    const stream = new PassThrough();
    stream.write(mediaBytes);
    const { hooks, deps } = setup({
      resolveSource: async () => ({
        kind: "ok",
        source: source({ thumbnailPath: null }),
      }),
      fs: {
        stat: async () => ({ size: mediaBytes.length }),
        readFile: async () => thumbBytes,
        createReadStream: () => stream,
      },
      fetch: vi.fn(async () => new Response(null, { status: 500 })) as unknown as typeof fetch,
    });
    try {
      await expect(run(deps, hooks)).resolves.toEqual({
        kind: "failed",
        error: "network",
        retryable: true,
      });
      expect(stream.destroyed).toBe(true);
    } finally {
      stream.destroy();
    }
  });

  it("reports offline instead of spending an attempt when the network is down", async () => {
    const { hooks, deps } = setup({
      isOnline: () => false,
      fetch: vi.fn(async () => {
        throw new TypeError("fetch failed");
      }) as unknown as typeof fetch,
    });
    await expect(run(deps, hooks)).resolves.toEqual({ kind: "offline" });
  });

  it("reports unauthorized when the server answers 401 on intent", async () => {
    const { hooks, deps } = setup({
      createIntent: vi.fn(async () => {
        throw { kind: "unauthorized" };
      }),
    });
    await expect(run(deps, hooks)).resolves.toEqual({ kind: "unauthorized" });
  });

  it("requires a durable intent key checkpoint before creating an intent even with an existing key", async () => {
    const { hooks, deps, createIntent } = setup();
    const setIntentKey = vi.fn(async () => {
      throw new Error("disk full");
    });
    hooks.setIntentKey = setIntentKey;
    await expect(run(deps, hooks, { intentKey: "existing-key" })).rejects.toThrow("disk full");
    expect(setIntentKey).toHaveBeenCalledWith("existing-key");
    expect(createIntent).not.toHaveBeenCalled();
  });

  it("keeps the default response wait at 120 seconds for slow uplinks", () => {
    expect(DEFAULT_UPLOAD_RESPONSE_TIMEOUT_MS).toBe(120_000);
  });
});
