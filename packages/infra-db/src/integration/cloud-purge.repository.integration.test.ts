import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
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
    expect(await repo.nextPending(10, 5)).toEqual([]);

    await db.delete(userTable).where(eq(userTable.id, USER));
    expect((await repo.nextPending(10, 5)).map((j) => j.userId)).toContain(USER);
  });

  it("nextPending filters out exhausted jobs before applying the limit", async () => {
    const old = new Date(0);
    await db.insert(cloudPurgeTable).values(
      Array.from({ length: 5 }, (_, n) => ({
        userId: `${GHOST}-exhausted-${n}`,
        attempts: 5,
        createdAt: old,
      })),
    );
    await repo.enqueue(GHOST);
    expect((await repo.nextPending(2, 5)).map((j) => j.userId)).toEqual([GHOST]);
  });
});
