import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { UPLOAD_TICKET_WINDOW_SECONDS } from "@kaipu/domain/constants";
import type { PurgeJob } from "@kaipu/domain/repositories";
import { eq, like } from "drizzle-orm";
import type { DatabaseClient } from "../client";
import { CloudPurgeRepository } from "../repositories/cloud-purge.repository";
import { userTable } from "../schema/auth";
import { cloudPurgeTable } from "../schema/cloud";

const url = process.env.TEST_DATABASE_URL;
// Fail, never skip: see cloud-asset.repository.integration.test.ts.
if (!url) {
  throw new Error(
    "TEST_DATABASE_URL is not set, so these tests would report success without reaching a " +
      "database. Point it at a THROWAWAY database: this suite creates and deletes rows.",
  );
}

describe("CloudPurgeRepository (real database)", () => {
  let db: DatabaseClient;
  let repo: CloudPurgeRepository;
  const run = `it-purge-${crypto.randomUUID()}`;
  const USER = `${run}-user`;
  const GHOST = `${run}-ghost`;
  const WINDOW_MS = UPLOAD_TICKET_WINDOW_SECONDS * 1000;
  // Fixed 1970 clock: this run's rows sort before any foreign rows left in the throwaway
  // database, so foreign jobs cannot consume the limit, while its cutoff still separates the
  // two sides of the ticket-window boundary.
  const NOW = new Date(WINDOW_MS + 60_000);
  const CUTOFF = new Date(NOW.getTime() - WINDOW_MS);
  const OLD = new Date(0);
  const mine = (jobs: PurgeJob[]) => jobs.filter((j) => j.userId.startsWith(`${run}-`));

  beforeAll(async () => {
    const { createDatabaseClient } = await import("../client");
    db = createDatabaseClient(url);
    repo = new CloudPurgeRepository(db);
  });

  beforeEach(async () => {
    await db.delete(cloudPurgeTable).where(like(cloudPurgeTable.userId, `${run}-%`));
    await db.delete(userTable).where(eq(userTable.id, USER));
  });

  afterAll(async () => {
    await db.delete(cloudPurgeTable).where(like(cloudPurgeTable.userId, `${run}-%`));
    await db.delete(userTable).where(eq(userTable.id, USER));
  });

  it("nextPending never returns a job whose user row still exists", async () => {
    await db.insert(userTable).values({ id: USER, name: "it", email: `${USER}@example.com` });
    await repo.enqueue(USER);
    await db
      .update(cloudPurgeTable)
      .set({ createdAt: OLD })
      .where(eq(cloudPurgeTable.userId, USER));
    expect(mine(await repo.nextPending(10, 5, NOW))).toEqual([]);

    await db.delete(userTable).where(eq(userTable.id, USER));
    expect(mine(await repo.nextPending(10, 5, NOW)).map((j) => j.userId)).toEqual([USER]);
  });

  it("nextPending filters out exhausted jobs before applying the limit", async () => {
    await db.insert(cloudPurgeTable).values(
      Array.from({ length: 5 }, (_, n) => ({
        userId: `${GHOST}-exhausted-${n}`,
        attempts: 5,
        createdAt: OLD,
      })),
    );
    await repo.enqueue(GHOST);
    await db
      .update(cloudPurgeTable)
      .set({ createdAt: new Date(1) })
      .where(eq(cloudPurgeTable.userId, GHOST));
    expect(mine(await repo.nextPending(2, 5, NOW)).map((j) => j.userId)).toEqual([GHOST]);
  });

  it("nextPending picks up a job only once the whole ticket window has passed", async () => {
    const atCutoff = `${run}-at-cutoff`;
    const inside = `${run}-inside-window`;
    await db.insert(cloudPurgeTable).values([
      { userId: atCutoff, createdAt: CUTOFF },
      { userId: inside, createdAt: new Date(CUTOFF.getTime() + 1) },
    ]);
    expect(mine(await repo.nextPending(10, 5, NOW)).map((j) => j.userId)).toEqual([atCutoff]);
  });
});
