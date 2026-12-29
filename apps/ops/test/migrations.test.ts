import { getMigrations } from "better-auth/db/migration";
import { describe, expect, it } from "vitest";
import { makeAuth } from "../src/auth";
import { testEnv } from "./helpers";

describe("D1 migrations", () => {
  it("leave nothing for Better Auth to create or add", async () => {
    const plan = await getMigrations(makeAuth(testEnv).options);
    expect(plan.toBeCreated).toEqual([]);
    expect(plan.toBeAdded).toEqual([]);
    expect(plan.toBeAddedIndexes).toEqual([]);
    expect(plan.unsafeChanges).toEqual([]);
    expect(plan.schemaProblems).toEqual([]);
  });

  it("create the unique featureGrant userId+key index", async () => {
    const { results } = await testEnv.DB.prepare('pragma index_list("featureGrant")').all<{
      name: string;
      unique: number;
    }>();
    expect(results).toContainEqual(
      expect.objectContaining({ name: "featureGrant_userId_key_uidx", unique: 1 }),
    );
  });

  it("let a grant name a Kaipu account that ops does not store", async () => {
    const { results } = await testEnv.DB.prepare('pragma foreign_key_list("featureGrant")').all();
    expect(results).toEqual([]);
  });

  it("keep the grants that existed before the featureGrant rebuild", async () => {
    const rebuild = testEnv.TEST_MIGRATIONS.find(({ name }) => name.startsWith("0003_"))!;
    const insert = `insert into "featureGrant" ("id", "userId", "key", "source", "decidedBy", "createdAt")
      values ('kept', 'someone', 'synced-workspaces', 'granted', null, '2026-01-01T00:00:00.000Z')`;
    await testEnv.DB.batch([insert, ...rebuild.queries].map((q) => testEnv.DB.prepare(q)));
    const row = await testEnv.DB.prepare(
      `select "userId", "source" from "featureGrant" where "id" = 'kept'`,
    ).first();
    expect(row).toEqual({ userId: "someone", source: "granted" });
  });
});
