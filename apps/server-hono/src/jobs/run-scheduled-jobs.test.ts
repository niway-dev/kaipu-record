import type { ICloudAssetRepository, ICloudPurgeRepository } from "@kaipu/domain/repositories";
import type { IStorageService } from "@kaipu/domain/services";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ORPHAN_ACCOUNT_BATCH,
  ORPHAN_LOOKBACK_MS,
  PURGE_BATCH,
  PURGE_MAX_ATTEMPTS,
  PURGE_MAX_OBJECTS,
  RETRY_DELETES_BATCH,
  runScheduledJobs,
  SWEEP_BATCH,
} from "./run-scheduled-jobs";

function makeDeps(overrides: { assets?: Partial<ICloudAssetRepository> } = {}) {
  const assets = {
    listReservedExpiredBefore: vi.fn(async () => []),
    listDeleting: vi.fn(async () => []),
    listAccountsTouchedSince: vi.fn(async () => []),
    ...overrides.assets,
  } as unknown as ICloudAssetRepository;
  const purge = {
    nextPending: vi.fn(async () => []),
  } as unknown as ICloudPurgeRepository;
  return { assets, purge, storage: {} as IStorageService, now: new Date("2026-10-12T00:00:00Z") };
}

const events = (spy: { mock: { calls: unknown[][] } }): Record<string, unknown>[] =>
  spy.mock.calls.map((c) => JSON.parse(String(c[0])) as Record<string, unknown>);

afterEach(() => vi.restoreAllMocks());

describe("runScheduledJobs", () => {
  it("runs the four jobs with bounded batches and logs one summary", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const deps = makeDeps();
    await runScheduledJobs(deps);
    expect(deps.assets.listReservedExpiredBefore).toHaveBeenCalledWith(
      expect.any(Date),
      SWEEP_BATCH,
    );
    expect(deps.assets.listDeleting).toHaveBeenCalledWith(RETRY_DELETES_BATCH, expect.any(Date));
    expect(deps.purge.nextPending).toHaveBeenCalledWith(PURGE_BATCH, PURGE_MAX_ATTEMPTS, deps.now);
    expect(PURGE_MAX_OBJECTS).toBeGreaterThan(0);
    const sweep = events(log).filter((e) => e.name === "cloud.sweep");
    expect(sweep).toHaveLength(1);
    expect(sweep[0]).toMatchObject({
      released: 0,
      finishedDeletes: 0,
      purged: 0,
      purgeExhausted: false,
    });
  });

  it("sweeps orphan objects of the accounts touched within the lookback window", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const deps = makeDeps();
    await runScheduledJobs(deps);
    expect(deps.assets.listAccountsTouchedSince).toHaveBeenCalledWith(
      new Date(deps.now.getTime() - ORPHAN_LOOKBACK_MS),
      ORPHAN_ACCOUNT_BATCH,
      Math.floor(deps.now.getTime() / (15 * 60 * 1000)),
    );
    expect(events(log).filter((e) => e.name === "cloud.sweep.orphans")).toEqual([
      expect.objectContaining({ accounts: 0, deleted: 0, skipped: 0 }),
    ]);
  });

  it("isolates a failing job, logs a sanitized error and throws after the summary", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const deps = makeDeps({
      assets: {
        listReservedExpiredBefore: vi.fn(async () => {
          const err = new Error("https://r2.example/videos/u1/secret-key");
          err.name = "https://r2.example/videos/u1/secret-key";
          throw err;
        }),
      },
    });
    await expect(runScheduledJobs(deps)).rejects.toThrow(
      "Scheduled cloud cleanup failed: sweep-expired-reservations",
    );
    expect(deps.assets.listDeleting).toHaveBeenCalled();
    expect(deps.purge.nextPending).toHaveBeenCalled();
    expect(deps.assets.listAccountsTouchedSince).toHaveBeenCalled();
    const logged = events(log);
    expect(logged.filter((e) => e.name === "cloud.sweep")).toHaveLength(1);
    expect(logged.filter((e) => e.name === "cloud.sweep.failed")).toEqual([
      expect.objectContaining({
        job: "sweep-expired-reservations",
        error: "unknown",
      }),
    ]);
    expect(JSON.stringify(logged)).not.toContain("https://");
    expect(JSON.stringify(logged)).not.toContain("secret-key");
  });

  it("reports every job as failed, touches nothing, and throws when storage is missing", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const deps = { ...makeDeps(), storage: null };
    await expect(runScheduledJobs(deps)).rejects.toThrow("purge-account-objects");
    expect(deps.assets.listReservedExpiredBefore).not.toHaveBeenCalled();
    expect(deps.assets.listDeleting).not.toHaveBeenCalled();
    expect(deps.purge.nextPending).not.toHaveBeenCalled();
    expect(deps.assets.listAccountsTouchedSince).not.toHaveBeenCalled();
    expect(events(log).filter((e) => e.name === "cloud.sweep.failed")).toHaveLength(4);
    expect(events(log).filter((e) => e.name === "cloud.sweep")).toHaveLength(1);
  });
});
