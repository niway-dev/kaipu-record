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
    const migration = (prefix: string) =>
      testEnv.TEST_MIGRATIONS.find(({ name }) => name.startsWith(prefix))!.queries;
    const run = (queries: string[]) =>
      testEnv.DB.batch(queries.map((query) => testEnv.DB.prepare(query)));

    // Back to the table as 0002 left it, with its link to ops' own users.
    await run([
      'drop table "featureGrant"',
      ...migration("0002_").filter((query) => query.includes('"featureGrant"')),
    ]);
    const links = await testEnv.DB.prepare('pragma foreign_key_list("featureGrant")').all();
    expect(links.results).toHaveLength(1);

    const now = "'2026-01-01T00:00:00.000Z'";
    await run([
      `insert into "user" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt")
        values ('someone', 'Someone', 'someone@example.com', 1, ${now}, ${now})`,
      `insert into "featureGrant" ("id", "userId", "key", "source", "decidedBy", "createdAt")
        values ('kept', 'someone', 'synced-workspaces', 'granted', null, ${now})`,
      ...migration("0003_"),
    ]);
    const { results } = await testEnv.DB.prepare(
      'select "id", "userId", "source" from "featureGrant"',
    ).all();
    expect(results).toEqual([{ id: "kept", userId: "someone", source: "granted" }]);
  });
});
