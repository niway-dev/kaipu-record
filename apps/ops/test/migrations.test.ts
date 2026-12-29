import { describe, expect, it } from "vitest";
import { testEnv } from "./helpers";

async function columns(table: string): Promise<string[]> {
  const { results } = await testEnv.DB.prepare(`pragma table_info("${table}")`).all<{
    name: string;
  }>();
  return results.map((r) => r.name);
}

describe("D1 migrations", () => {
  it("create the Better Auth tables the adapter expects", async () => {
    const { results } = await testEnv.DB.prepare(
      "select name from sqlite_master where type = 'table' and name not like 'sqlite_%' and name not like '_cf_%' order by name",
    ).all<{ name: string }>();
    const tables = results.map((r) => r.name);
    for (const table of [
      "user",
      "session",
      "account",
      "verification",
      "rateLimit",
      "featureState",
      "featureGrant",
    ]) {
      expect(tables, table).toContain(table);
    }
  });

  it("give the features models every field the kit stores", async () => {
    expect(await columns("featureState")).toEqual(
      expect.arrayContaining(["id", "key", "mode", "optInAllowed", "updatedBy", "updatedAt"]),
    );
    expect(await columns("featureGrant")).toEqual(
      expect.arrayContaining(["id", "userId", "key", "source", "decidedBy", "createdAt"]),
    );
  });

  it("give the auth models their columns", async () => {
    expect(await columns("user")).toEqual(
      expect.arrayContaining([
        "id",
        "name",
        "email",
        "emailVerified",
        "image",
        "createdAt",
        "updatedAt",
      ]),
    );
    expect(await columns("session")).toEqual(
      expect.arrayContaining([
        "id",
        "expiresAt",
        "token",
        "createdAt",
        "updatedAt",
        "ipAddress",
        "userAgent",
        "userId",
      ]),
    );
    expect(await columns("account")).toEqual(
      expect.arrayContaining(["id", "accountId", "providerId", "userId", "createdAt", "updatedAt"]),
    );
    expect(await columns("verification")).toEqual(
      expect.arrayContaining(["id", "identifier", "value", "expiresAt", "createdAt", "updatedAt"]),
    );
    expect(await columns("rateLimit")).toEqual(
      expect.arrayContaining(["id", "key", "count", "lastRequest"]),
    );
  });
});
