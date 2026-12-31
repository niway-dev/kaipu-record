import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  DirectoryLimitError,
  DIRECTORY_MAX_ENTRIES,
  type PublishEntryInput,
} from "@kaipu/domain/schemas";
import { eq } from "drizzle-orm";
import type { DatabaseClient } from "../client";
import { WorkspaceDirectoryRepository } from "../repositories/workspace-directory.repository";
import { userTable } from "../schema/auth";
import { workspaceDirectoryEntryTable as entries } from "../schema/workspace-directory";

const url = process.env.TEST_DATABASE_URL;
// Fail, never skip: see cloud-asset.repository.integration.test.ts.
if (!url) {
  throw new Error(
    "TEST_DATABASE_URL is not set, so these tests would report success without reaching a " +
      "database. Point it at a THROWAWAY database: this suite creates and deletes rows.",
  );
}

describe("WorkspaceDirectoryRepository (real database)", () => {
  let db: DatabaseClient;
  let repo: WorkspaceDirectoryRepository;
  const run = crypto.randomUUID();
  const A = `it-dir-a-${run}`;
  const B = `it-dir-b-${run}`;
  const W = crypto.randomUUID();
  const now = () => new Date();
  const input = (over: Partial<PublishEntryInput> = {}): PublishEntryInput => ({
    name: "Work",
    color: "sky",
    initials: "WK",
    connection: { kind: "local" },
    ...over,
  });

  beforeAll(async () => {
    const { createDatabaseClient } = await import("../client");
    db = createDatabaseClient(url);
    repo = new WorkspaceDirectoryRepository(db);
    for (const id of [A, B]) {
      await db
        .insert(userTable)
        .values({ id, name: "it", email: `${id}@example.com` })
        .onConflictDoNothing();
    }
  });
  beforeEach(async () => {
    for (const id of [A, B]) await db.delete(entries).where(eq(entries.userId, id));
  });
  afterAll(async () => {
    for (const id of [A, B]) await db.delete(userTable).where(eq(userTable.id, id));
  });

  it("keeps one entry per user and workspace, scoped by user", async () => {
    await repo.upsert(A, W, input({ name: "A" }), now());
    await repo.upsert(A, W, input({ name: "A2" }), now());
    await repo.upsert(B, W, input({ name: "B" }), now());
    expect((await repo.list(A)).map((e) => e.name)).toEqual(["A2"]);
    expect(await repo.update(B, W, { name: "B2" }, now())).toMatchObject({ name: "B2" });
    expect((await repo.list(A))[0]?.name).toBe("A2");
    await repo.delete(B, W);
    expect(await repo.list(A)).toHaveLength(1);
    expect(await repo.list(B)).toEqual([]);
  });

  it("update on a missing entry returns null and creates nothing", async () => {
    expect(await repo.update(A, W, { name: "x" }, now())).toBeNull();
    expect(await repo.removeSeenOn(A, W, "laptop-0001", now())).toBeNull();
    expect(await repo.list(A)).toEqual([]);
  });

  it("refreshes and removes seenOn lines", async () => {
    await repo.upsert(
      A,
      W,
      input({ seenOn: { installationId: "laptop-0001", label: "L1" } }),
      now(),
    );
    await repo.update(A, W, { seenOn: { installationId: "laptop-0002", label: "L2" } }, now());
    await repo.update(A, W, { seenOn: { installationId: "laptop-0001", label: "L1b" } }, now());
    const e = (await repo.list(A))[0];
    expect(e?.seenOn.map((l) => l.label).sort()).toEqual(["L1b", "L2"]);
    const after = await repo.removeSeenOn(A, W, "laptop-0001", now());
    expect(after?.seenOn.map((l) => l.installationId)).toEqual(["laptop-0002"]);
  });

  it("a refresh with fields and seenOn commits both, and on a missing entry changes nothing", async () => {
    expect(
      await repo.update(
        A,
        W,
        { name: "Ghost", seenOn: { installationId: "laptop-0001", label: "L1" } },
        now(),
      ),
    ).toBeNull();
    expect(await repo.list(A)).toEqual([]);
    await repo.upsert(A, W, input({ name: "Before" }), now());
    const e = await repo.update(
      A,
      W,
      { name: "After", seenOn: { installationId: "laptop-0001", label: "L1" } },
      now(),
    );
    expect(e?.name).toBe("After");
    expect(e?.seenOn.map((l) => l.installationId)).toEqual(["laptop-0001"]);
    expect((await repo.list(A))[0]?.name).toBe("After");
  });

  it("concurrent seenOn refreshes from two installations both land", async () => {
    await repo.upsert(A, W, input(), now());
    await Promise.all([
      repo.update(A, W, { seenOn: { installationId: "laptop-0001", label: "L1" } }, now()),
      repo.update(A, W, { seenOn: { installationId: "laptop-0002", label: "L2" } }, now()),
    ]);
    expect((await repo.list(A))[0]?.seenOn).toHaveLength(2);
  });

  it("refuses a new entry over the cap but still replaces an existing one", async () => {
    await db.insert(entries).values(
      Array.from({ length: DIRECTORY_MAX_ENTRIES }, (_, i) => ({
        userId: A,
        workspaceId: `w-${i}`,
        name: "n",
        color: "sky",
        initials: "N",
        connection: { kind: "local" as const },
      })),
    );
    await expect(repo.upsert(A, W, input(), now())).rejects.toBeInstanceOf(DirectoryLimitError);
    await repo.upsert(A, "w-0", input({ name: "again" }), now());
  });

  it("deletes the entries with the account (cascade)", async () => {
    await repo.upsert(B, W, input(), now());
    await db.delete(userTable).where(eq(userTable.id, B));
    expect(await repo.list(B)).toEqual([]);
    await db
      .insert(userTable)
      .values({ id: B, name: "it", email: `${B}@example.com` })
      .onConflictDoNothing();
  });
});
