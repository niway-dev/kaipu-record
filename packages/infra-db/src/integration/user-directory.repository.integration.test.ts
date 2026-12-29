import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { inArray } from "drizzle-orm";
import type { DatabaseClient } from "../client";
import { UserDirectoryRepository } from "../repositories/user-directory.repository";
import { userTable } from "../schema/auth";

const url = process.env.TEST_DATABASE_URL;
// Fail, never skip: see cloud-asset.repository.integration.test.ts.
if (!url) {
  throw new Error(
    "TEST_DATABASE_URL is not set, so these tests would report success without reaching a " +
      "database. Point it at a THROWAWAY database: this suite creates and deletes rows.",
  );
}

describe("UserDirectoryRepository (real database)", () => {
  let db: DatabaseClient;
  let repo: UserDirectoryRepository;
  const run = crypto.randomUUID();
  const ana = { id: `it-ana-${run}`, name: `Ana ${run}`, email: `ana_1-${run}@example.com` };
  const bea = { id: `it-bea-${run}`, name: `Bea ${run}`, email: `anax1-${run}@example.com` };
  const ids = [ana.id, bea.id];

  beforeAll(async () => {
    const { createDatabaseClient } = await import("../client");
    db = createDatabaseClient(url);
    repo = new UserDirectoryRepository(db);
    await db.insert(userTable).values([ana, bea]);
  });
  afterAll(async () => {
    await db.delete(userTable).where(inArray(userTable.id, ids));
  });

  it("finds people by part of the name or email, whatever the case, up to the limit", async () => {
    expect(await repo.search(`BEA ${run}`, 10)).toEqual([bea]);
    expect(await repo.search(`${run}@EXAMPLE`, 10)).toHaveLength(2);
    expect(await repo.search(`${run}@example`, 1)).toHaveLength(1);
  });

  it("matches % and _ as text, not as wildcards", async () => {
    expect(await repo.search(`ana_1-${run}`, 10)).toEqual([ana]);
    expect(await repo.search(`%${run}`, 10)).toEqual([]);
  });

  it("looks people up by id and by exact email", async () => {
    expect(await repo.findByIds([ana.id, "nobody"])).toEqual([ana]);
    expect(await repo.findByIds([])).toEqual([]);
    expect(await repo.findByEmail(bea.email)).toEqual(bea);
    expect(await repo.findByEmail(`nobody-${run}@example.com`)).toBeNull();
  });
});
