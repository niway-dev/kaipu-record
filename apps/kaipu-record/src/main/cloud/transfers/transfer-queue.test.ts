import { describe, expect, it, vi } from "vitest";
import {
  MAX_AUTOMATIC_RETRIES,
  retryBackoffMs,
  toTransferView,
  TransferQueue,
  type PersistedTransfer,
} from "./transfer-queue";

function makeQueue(now = 1_000, random = 0.5, initial: PersistedTransfer[] = []) {
  let clock = now;
  const onChange = vi.fn();
  const queue = new TransferQueue(initial, {
    now: () => clock,
    random: () => random,
    onChange,
  });
  return {
    queue,
    onChange,
    advance: (ms: number) => {
      clock += ms;
    },
    clock: () => clock,
  };
}

const upload = (queue: TransferQueue, id = "t1", assetId = "asset-1") =>
  queue.addUpload({
    transferId: id,
    assetId,
    localId: `local-${id}`,
    workspaceId: "ws1",
  });

describe("retryBackoffMs", () => {
  it("uses 2 s → 8 s → 30 s with ±20 % jitter", () => {
    expect(retryBackoffMs(0, 0.5)).toBe(2_000);
    expect(retryBackoffMs(1, 0.5)).toBe(8_000);
    expect(retryBackoffMs(2, 0.5)).toBe(30_000);
    expect(retryBackoffMs(0, 0)).toBe(1_600);
    expect(retryBackoffMs(0, 1)).toBe(2_400);
    expect(retryBackoffMs(1, 0)).toBe(6_400);
    expect(retryBackoffMs(1, 1)).toBe(9_600);
    expect(retryBackoffMs(2, 0)).toBe(24_000);
    expect(retryBackoffMs(2, 1)).toBe(36_000);
    // Index beyond the table holds the last delay.
    expect(retryBackoffMs(9, 0.5)).toBe(30_000);
  });
});

describe("TransferQueue", () => {
  it("enqueues an upload as queued, holds the item and exposes only safe view fields", () => {
    const { queue, onChange } = makeQueue();
    const added = upload(queue);
    expect(added).toMatchObject({
      transferId: "t1",
      direction: "upload",
      assetId: "asset-1",
      localId: "local-t1",
      workspaceId: "ws1",
      state: "queued",
      attempts: 0,
      error: null,
    });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(queue.isUploading("ws1", "local-t1", "asset-1")).toBe(true);
    expect(queue.isUploading("ws2", "local-t1", "asset-1")).toBe(false);
    expect(queue.isUploading("ws1", "other", "other-asset")).toBe(false);
    // A different asset that reused the local id is not held by this upload.
    expect(queue.isUploading("ws1", "local-t1", "other-asset")).toBe(false);
    expect(queue.transferForAsset("asset-1")?.transferId).toBe("t1");
    expect(queue.hasUploadFor("asset-1")?.transferId).toBe("t1");

    queue.setIntentKey("t1", "secret-intent-key");
    queue.setRevisionId("t1", "secret-revision");
    const view = toTransferView(queue.get("t1")!);
    expect(view).toEqual({
      transferId: "t1",
      direction: "upload",
      assetId: "asset-1",
      localId: "local-t1",
      workspaceId: "ws1",
      state: "queued",
      progress: null,
      error: null,
      missingBytes: null,
      attempts: 0,
      createdAt: 1_000,
      updatedAt: 1_000,
    });
    const serialized = JSON.stringify(view);
    expect(serialized).not.toContain("secret-intent-key");
    expect(serialized).not.toContain("secret-revision");
  });

  it("moves through preparing → uploading → verifying with progress and timestamps", () => {
    const { queue, advance } = makeQueue();
    upload(queue);
    queue.setIntentKey("t1", "key");
    queue.setRevisionId("t1", "rev");
    expect(queue.beginPreparing("t1")).toBe(true);
    expect(queue.get("t1")?.state).toBe("preparing");
    advance(10);
    expect(queue.setUploading("t1", 100)).toBe(true);
    expect(queue.get("t1")).toMatchObject({
      state: "uploading",
      bytesTotal: 100,
      bytesDone: 0,
      updatedAt: 1_010,
    });
    advance(10);
    queue.setProgress("t1", 40);
    expect(toTransferView(queue.get("t1")!).progress).toEqual({ sentBytes: 40, totalBytes: 100 });
    queue.setProgress("t1", 250);
    expect(queue.get("t1")?.bytesDone).toBe(100);
    advance(10);
    queue.beginVerifying("t1");
    expect(queue.get("t1")).toMatchObject({ state: "verifying", bytesDone: null });
    expect(toTransferView(queue.get("t1")!).progress).toBeNull();
    expect(queue.remove("t1")?.transferId).toBe("t1");
    expect(queue.list()).toEqual([]);
  });

  it("runs one upload lane at a time in FIFO order and keeps the download lane parallel", () => {
    const download: PersistedTransfer = {
      transferId: "d1",
      direction: "download",
      assetId: "asset-d",
      localId: "local-d",
      workspaceId: "ws1",
      state: "queued",
      intentKey: null,
      revisionId: null,
      attempts: 0,
      bytesTotal: null,
      bytesDone: null,
      error: null,
      missingBytes: null,
      createdAt: 900,
      updatedAt: 900,
    };
    const { queue } = makeQueue(1_000, 0.5, [download]);
    upload(queue, "t1", "asset-1");
    upload(queue, "t2", "asset-2");
    expect(queue.nextRunnable("upload")?.transferId).toBe("t1");
    expect(queue.nextRunnable("download")?.transferId).toBe("d1");
    queue.beginPreparing("t1");
    expect(queue.laneBusy("upload")).toBe(true);
    expect(queue.nextRunnable("upload")).toBeNull();
    expect(queue.nextRunnable("download")?.transferId).toBe("d1");
    queue.setUploading("t1", 10);
    expect(queue.nextRunnable("upload")).toBeNull();
    queue.beginVerifying("t1");
    expect(queue.nextRunnable("upload")).toBeNull();
    queue.remove("t1");
    expect(queue.nextRunnable("upload")?.transferId).toBe("t2");
  });

  it("retries with exponential backoff, jitter and three automatic retries then fails", () => {
    const { queue, advance, clock } = makeQueue(1_000, 0.5);
    upload(queue);
    queue.beginPreparing("t1");

    queue.attemptFailed("t1", "network", { retryable: true });
    expect(queue.get("t1")).toMatchObject({ state: "queued", attempts: 1, error: null });
    expect(queue.nextWakeAt()).toBe(clock() + 2_000);
    expect(queue.nextRunnable("upload", clock())).toBeNull();
    advance(1_999);
    expect(queue.nextRunnable("upload", clock())).toBeNull();
    advance(1);
    expect(queue.nextRunnable("upload", clock())?.transferId).toBe("t1");

    queue.beginPreparing("t1");
    queue.attemptFailed("t1", "network", { retryable: true });
    expect(queue.get("t1")).toMatchObject({ state: "queued", attempts: 2 });
    expect(queue.nextWakeAt()).toBe(clock() + 8_000);
    advance(8_000);

    queue.beginPreparing("t1");
    queue.attemptFailed("t1", "network", { retryable: true });
    expect(queue.get("t1")).toMatchObject({ state: "queued", attempts: 3 });
    expect(queue.nextWakeAt()).toBe(clock() + 30_000);
    advance(30_000);

    queue.beginPreparing("t1");
    queue.attemptFailed("t1", "network", { retryable: true });
    expect(queue.get("t1")).toMatchObject({
      state: "failed",
      attempts: MAX_AUTOMATIC_RETRIES,
      error: "network",
    });
    expect(queue.nextWakeAt()).toBeNull();
  });

  it("fails immediately with the error and missing bytes when not retryable", () => {
    const { queue, clock } = makeQueue();
    upload(queue);
    queue.attemptFailed("t1", "quota-exceeded", { retryable: false, missingBytes: 350 });
    expect(queue.get("t1")).toMatchObject({
      state: "failed",
      error: "quota-exceeded",
      missingBytes: 350,
      attempts: 0,
    });
    expect(queue.nextWakeAt()).toBeNull();
    expect(clock()).toBe(1_000);
  });

  it("applies jitter from the injected random roll", () => {
    const { queue, clock } = makeQueue(1_000, 0);
    upload(queue);
    queue.attemptFailed("t1", "network", { retryable: true });
    expect(queue.nextWakeAt()).toBe(clock() + 1_600);
  });

  it("pauses in-flight items offline without consuming an attempt and resumes on online", () => {
    const { queue } = makeQueue();
    upload(queue);
    queue.beginPreparing("t1");
    queue.setUploading("t1", 100);
    queue.setProgress("t1", 50);
    expect(queue.markOffline()).toBe(true);
    expect(queue.get("t1")).toMatchObject({
      state: "paused-offline",
      attempts: 0,
      bytesDone: null,
      error: null,
    });
    // A second offline mark is a no-op.
    expect(queue.markOffline()).toBe(false);
    expect(queue.markOnline()).toBe(true);
    expect(queue.get("t1")).toMatchObject({
      state: "queued",
      attempts: 0,
      bytesDone: null,
      error: null,
    });
    expect(queue.markOnline()).toBe(false);
  });

  it("never holds a failed upload and matches the asset, not a reused localId", () => {
    const { queue } = makeQueue();
    upload(queue, "t1", "asset-1");
    queue.attemptFailed("t1", "conflict", { retryable: false });
    expect(queue.get("t1")?.state).toBe("failed");
    expect(queue.isUploading("ws1", "local-t1", "asset-1")).toBe(false);
    queue.addUpload({
      transferId: "t2",
      assetId: "asset-2",
      localId: "local-t1",
      workspaceId: "ws1",
    });
    expect(queue.isUploading("ws1", "local-t1", "asset-1")).toBe(false);
    expect(queue.isUploading("ws1", "local-t1", "asset-2")).toBe(true);
  });

  it("frees the lane and releases the hold once a cancelling attempt has stopped", () => {
    const { queue } = makeQueue();
    upload(queue, "t1", "asset-1");
    queue.setUploading("t1", 10);
    queue.markCancelling("t1");
    expect(queue.laneBusy("upload")).toBe(false);
    expect(queue.isUploading("ws1", "local-t1", "asset-1")).toBe(true);
    queue.releaseHold("t1");
    expect(queue.isUploading("ws1", "local-t1", "asset-1")).toBe(false);
    expect(queue.get("t1")?.state).toBe("cancelling");
    upload(queue, "t2", "asset-2");
    expect(queue.nextRunnable("upload")?.transferId).toBe("t2");
  });

  it("moves every non-failed item to paused-auth on a 401 but leaves cancelling alone", () => {
    const { queue } = makeQueue();
    upload(queue, "t1", "asset-1");
    upload(queue, "t2", "asset-2");
    queue.markCancelling("t1");
    expect(queue.markUnauthorized()).toBe(true);
    expect(queue.get("t1")?.state).toBe("cancelling");
    expect(queue.get("t2")?.state).toBe("paused-auth");
    expect(queue.resumeAfterAuth()).toBe(true);
    expect(queue.get("t1")?.state).toBe("cancelling");
    expect(queue.get("t2")?.state).toBe("queued");
  });

  it("keeps interrupted items interrupted across auth changes", () => {
    const { queue } = makeQueue(1_000, 0.5, [
      {
        transferId: "i1",
        direction: "upload",
        assetId: "asset-i",
        localId: "local-i",
        workspaceId: "ws1",
        state: "interrupted",
        intentKey: "key-i",
        revisionId: "rev-i",
        attempts: 1,
        bytesTotal: 10,
        bytesDone: null,
        error: null,
        missingBytes: null,
        createdAt: 1,
        updatedAt: 1,
      },
    ]);
    upload(queue, "t2", "asset-2");
    expect(queue.markUnauthorized()).toBe(true);
    expect(queue.get("i1")?.state).toBe("interrupted");
    expect(queue.get("t2")?.state).toBe("paused-auth");
    expect(queue.resumeAfterAuth()).toBe(true);
    expect(queue.get("i1")?.state).toBe("interrupted");
    expect(queue.get("t2")?.state).toBe("queued");
  });

  it("moves every non-failed item to paused-auth on a 401 and resumes on auth return", () => {
    const { queue } = makeQueue();
    upload(queue, "t1", "asset-1");
    upload(queue, "t2", "asset-2");
    upload(queue, "t3", "asset-3");
    queue.attemptFailed("t3", "quota-exceeded", { retryable: false });
    queue.beginPreparing("t1");
    expect(queue.markUnauthorized()).toBe(true);
    expect(queue.get("t1")?.state).toBe("paused-auth");
    expect(queue.get("t2")?.state).toBe("paused-auth");
    expect(queue.get("t3")?.state).toBe("failed");
    expect(queue.markUnauthorized()).toBe(false);

    expect(queue.resumeAfterAuth()).toBe(true);
    expect(queue.get("t1")?.state).toBe("queued");
    expect(queue.get("t2")?.state).toBe("queued");
    expect(queue.get("t3")?.state).toBe("failed");
    expect(queue.resumeAfterAuth()).toBe(false);
  });

  it("manual Retry resets attempts and error while keeping intentKey and revisionId", () => {
    const { queue } = makeQueue();
    upload(queue);
    queue.setIntentKey("t1", "key");
    queue.setRevisionId("t1", "rev");
    queue.beginPreparing("t1");
    queue.attemptFailed("t1", "conflict", { retryable: false });
    expect(queue.retry("t1")).toBe(true);
    expect(queue.get("t1")).toMatchObject({
      state: "queued",
      attempts: 0,
      error: null,
      missingBytes: null,
      intentKey: "key",
      revisionId: "rev",
    });
    // A queued item is not retried, and an unknown id is false.
    expect(queue.retry("t1")).toBe(false);
    expect(queue.retry("missing")).toBe(false);

    // Interrupted and paused-offline items are retryable too.
    queue.beginPreparing("t1");
    queue.markOffline();
    expect(queue.retry("t1")).toBe(true);
    const interrupted = makeQueue(1_000, 0.5, [
      {
        transferId: "t9",
        direction: "upload",
        assetId: "asset-9",
        localId: "local-t9",
        workspaceId: "ws1",
        state: "interrupted",
        intentKey: "key-9",
        revisionId: "rev-9",
        attempts: 1,
        bytesTotal: 10,
        bytesDone: null,
        error: null,
        missingBytes: null,
        createdAt: 1,
        updatedAt: 1,
      },
    ]);
    expect(interrupted.queue.retry("t9")).toBe(true);
    expect(interrupted.queue.get("t9")).toMatchObject({
      state: "queued",
      attempts: 0,
      intentKey: "key-9",
      revisionId: "rev-9",
    });
  });

  it("retries all pending items and clears finished (failed) ones", () => {
    const { queue } = makeQueue();
    upload(queue, "t1", "asset-1");
    upload(queue, "t2", "asset-2");
    upload(queue, "t3", "asset-3");
    queue.attemptFailed("t1", "conflict", { retryable: false });
    queue.attemptFailed("t2", "conflict", { retryable: false });
    queue.beginPreparing("t3");
    expect(queue.retryAllPending()).toBe(2);
    expect(queue.list().map((t) => t.state)).toEqual(["queued", "queued", "preparing"]);
    queue.attemptFailed("t1", "conflict", { retryable: false });
    expect(queue.clearFinished()).toBe(1);
    expect(queue.list().map((t) => t.transferId)).toEqual(["t2", "t3"]);
    expect(queue.clearFinished()).toBe(0);
  });

  it("exposes the newest transfer per asset and clear lists", () => {
    const { queue, advance } = makeQueue();
    upload(queue, "t1", "asset-1");
    advance(5);
    queue.attemptFailed("t1", "conflict", { retryable: false });
    advance(5);
    upload(queue, "t2", "asset-1");
    expect(queue.transferForAsset("asset-1")?.transferId).toBe("t2");
    expect(queue.transferForAsset("nope")).toBeNull();
    expect(queue.list()).toHaveLength(2);
    expect(queue.get("nope")).toBeNull();
  });
});
