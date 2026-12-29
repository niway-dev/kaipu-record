import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { PersistedTransfer } from "./transfer-queue";
import { recoverState, TransferStore } from "./transfer-store";

const base = (overrides: Partial<PersistedTransfer> = {}): PersistedTransfer => ({
  transferId: "t1",
  direction: "upload",
  assetId: "a1",
  localId: "Demo",
  workspaceId: "ws1",
  state: "queued",
  intentKey: null,
  revisionId: null,
  attempts: 0,
  bytesTotal: 100,
  bytesDone: 0,
  error: null,
  missingBytes: null,
  createdAt: 10,
  updatedAt: 20,
  ...overrides,
});

describe("TransferStore", () => {
  let dir: string;
  let store: TransferStore;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "kaipu-transfers-store-"));
    store = new TransferStore(dir);
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("round-trips per account atomically with no temp file left", async () => {
    await store.save("u1", [base({ transferId: "t1" })]);
    await store.save("u2", [base({ transferId: "t2", assetId: "a2" })]);
    expect(store.path("u1")).toBe(join(dir, "cloud-transfers", "u1.json"));
    expect((await store.load("u1")).map((t) => t.transferId)).toEqual(["t1"]);
    expect((await store.load("u2")).map((t) => t.transferId)).toEqual(["t2"]);
    expect(await readdir(join(dir, "cloud-transfers"))).toEqual(["u1.json", "u2.json"]);
  });

  it("returns an empty queue when the account has no file yet", async () => {
    expect(await store.load("u1")).toEqual([]);
  });

  it("reloads in-flight items as interrupted with no progress, and keeps queued ones queued", async () => {
    await store.save("u1", [
      base({ transferId: "p", state: "preparing", bytesDone: 5 }),
      base({ transferId: "u", state: "uploading", bytesDone: 50 }),
      base({ transferId: "v", state: "verifying", bytesDone: 90 }),
      base({ transferId: "d", state: "downloading", bytesDone: 12 }),
      base({ transferId: "c", state: "cancelling", bytesDone: 12 }),
      base({ transferId: "q", state: "queued", bytesDone: 12 }),
      base({ transferId: "f", state: "failed", error: "network", attempts: 3 }),
      base({ transferId: "o", state: "paused-offline", attempts: 1 }),
      base({ transferId: "a", state: "paused-auth", attempts: 2 }),
    ]);
    // Progress is never persisted while a transfer is in flight.
    const raw = JSON.parse(await readFile(store.path("u1"), "utf-8")) as {
      transfers: Array<{ transferId: string; bytesDone: number | null }>;
    };
    expect(raw.transfers.find((t) => t.transferId === "u")?.bytesDone).toBeNull();
    expect(raw.transfers.find((t) => t.transferId === "q")?.bytesDone).toBe(12);

    const loaded = await store.load("u1");
    expect(Object.fromEntries(loaded.map((t) => [t.transferId, t.state]))).toEqual({
      p: "interrupted",
      u: "interrupted",
      v: "interrupted",
      d: "interrupted",
      c: "cancelling",
      q: "queued",
      f: "failed",
      o: "paused-offline",
      a: "paused-auth",
    });
    expect(loaded.every((t) => t.bytesDone === null)).toBe(true);
    expect(loaded.find((t) => t.transferId === "f")).toMatchObject({
      error: "network",
      attempts: 3,
    });
  });

  it("keeps a file with an unknown version untouched and starts empty", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await mkdir(dirname(store.path("u1")), { recursive: true });
    await writeFile(
      store.path("u1"),
      JSON.stringify({ version: 2, userId: "u1", transfers: [{ future: true }] }),
    );
    const before = await readFile(store.path("u1"), "utf-8");
    expect(await store.load("u1")).toEqual([]);
    expect(error).toHaveBeenCalledWith("transfers.store.unreadable");
    await store.save("u1", [base()]);
    expect(await readFile(store.path("u1"), "utf-8")).toBe(before);
    error.mockRestore();
  });

  it("keeps a corrupt file untouched and starts empty without deleting user data", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await mkdir(dirname(store.path("u1")), { recursive: true });
    await writeFile(store.path("u1"), "{not json");
    expect(await store.load("u1")).toEqual([]);
    await store.save("u1", [base()]);
    expect(await readFile(store.path("u1"), "utf-8")).toBe("{not json");
    error.mockRestore();
  });

  it("drops malformed transfer records but keeps the valid ones", async () => {
    await mkdir(dirname(store.path("u1")), { recursive: true });
    await writeFile(
      store.path("u1"),
      JSON.stringify({
        version: 1,
        userId: "u1",
        transfers: [{ nope: true }, base({ transferId: "ok" })],
      }),
    );
    const loaded = await store.load("u1");
    expect(loaded.map((t) => t.transferId)).toEqual(["ok"]);
  });

  it("refuses a userId that is not a safe path segment", async () => {
    await expect(store.load("../x")).rejects.toThrow(/unsafe/);
    await expect(store.save("../x", [])).rejects.toThrow(/unsafe/);
  });

  it("serializes concurrent saves so the last queued write wins", async () => {
    await Promise.all([
      store.save("u1", [base({ transferId: "one" })]),
      store.save("u1", [base({ transferId: "two" })]),
      store.save("u1", [base({ transferId: "three" })]),
    ]);
    expect((await store.load("u1")).map((t) => t.transferId)).toEqual(["three"]);
  });

  it("maps every persisted state through recoverState, keeping cancelling a cancel", () => {
    expect(recoverState("queued")).toBe("queued");
    expect(recoverState("preparing")).toBe("interrupted");
    expect(recoverState("uploading")).toBe("interrupted");
    expect(recoverState("verifying")).toBe("interrupted");
    expect(recoverState("downloading")).toBe("interrupted");
    expect(recoverState("cancelling")).toBe("cancelling");
    expect(recoverState("failed")).toBe("failed");
    expect(recoverState("bogus")).toBeNull();
  });

  it("guards persisted attempts to a non-negative integer", async () => {
    const bad = [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, "3", null];
    await store.save(
      "u1",
      bad.map((attempts, index) =>
        base({ transferId: `t${index}`, attempts: attempts as unknown as number }),
      ) as PersistedTransfer[],
    );
    const loaded = await store.load("u1");
    expect(loaded.map((t) => t.attempts)).toEqual(bad.map(() => 0));
    await store.save("u1", [base({ attempts: 2 })]);
    expect((await store.load("u1"))[0]?.attempts).toBe(2);
  });

  it("logs no absolute paths or raw error objects when a file is unreadable", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await mkdir(store.path("u1"), { recursive: true });
    expect(await store.load("u1")).toEqual([]);
    expect(error).toHaveBeenCalled();
    for (const call of error.mock.calls) {
      for (const arg of call) {
        expect(typeof arg).toBe("string");
        expect(String(arg)).not.toContain(dir);
      }
    }
    // Unknown version too, not only the read failure above.
    error.mockClear();
    await rm(store.path("u1"), { recursive: true, force: true });
    await writeFile(store.path("u1"), JSON.stringify({ version: 9 }));
    expect(await store.load("u1")).toEqual([]);
    for (const call of error.mock.calls) {
      for (const arg of call) expect(String(arg)).not.toContain(dir);
    }
    error.mockRestore();
  });
});
