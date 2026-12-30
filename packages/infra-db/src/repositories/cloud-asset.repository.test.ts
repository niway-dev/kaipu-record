import { describe, expect, it } from "vitest";
import type { DatabaseClient } from "../client";
import { CloudAssetRepository } from "./cloud-asset.repository";

/**
 * A database whose conditional update refused the reservation, then answers the reads that
 * classify why. Only that classification is under test here; the SQL itself is covered by
 * `src/integration/`.
 */
function refusedBy(account: { usedBytes: number; reservedBytes: number; pendingUploads: number }) {
  // The first read asks whether the asset is tombstoned, the second reads the counters.
  const reads = [[], [account]];
  const db = {
    insert: () => ({ values: () => ({ onConflictDoNothing: async () => {} }) }),
    execute: async () => ({ rows: [{ asset: null, revision: null }] }),
    select: () => ({ from: () => ({ where: () => ({ limit: async () => reads.shift() }) }) }),
  };
  return new CloudAssetRepository(db as unknown as DatabaseClient);
}

const reservation = (capacityBytes: number | null) => ({
  userId: "u1",
  assetId: "asset",
  intentKey: "intent",
  revisionId: "revision",
  kind: "recording" as const,
  title: "Demo",
  durationSeconds: 1,
  derivedFromAssetId: null,
  storageKey: "videos/u1/asset/revision.mp4",
  thumbnailKey: null,
  contentType: "video/mp4",
  sizeBytes: 600,
  thumbnailBytes: 0,
  contentSha256: "47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=",
  reservedBytes: 600,
  ticketExpiresAt: new Date("2026-12-29T00:00:00Z"),
  capacityBytes,
  maxPending: 3,
});

// A pending upload may finish between the refused update and the read of the counters.
const oneJustFinished = { usedBytes: 600, reservedBytes: 1200, pendingUploads: 2 };

describe("CloudAssetRepository.reserve, refused", () => {
  it("is never over quota with no cap, even when a pending upload has just finished", async () => {
    const outcome = await refusedBy(oneJustFinished).reserve(reservation(null));

    expect(outcome).toEqual({ kind: "too-many-pending" });
  });

  it("says too many pending uploads at the limit", async () => {
    const outcome = await refusedBy({ ...oneJustFinished, pendingUploads: 3 }).reserve(
      reservation(10_000),
    );

    expect(outcome).toEqual({ kind: "too-many-pending" });
  });

  it("says the quota is exceeded under a cap, below the pending limit", async () => {
    const outcome = await refusedBy(oneJustFinished).reserve(reservation(2000));

    expect(outcome).toEqual({ kind: "quota-exceeded", usedBytes: 600, reservedBytes: 1200 });
  });
});
