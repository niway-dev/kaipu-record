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
});
