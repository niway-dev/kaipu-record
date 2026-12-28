import type { DirectoryEntry, PublishEntryInput, RefreshEntryInput } from "@kaipu/domain/schemas";
import { DIRECTORY_MAX_ENTRIES } from "@kaipu/domain/schemas";
import { call } from "@orpc/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Why the repository is an in-memory twin: apps/documentation/src/content/docs/backend/workspace-directory-api.md
const state = vi.hoisted(() => ({
  userId: "user-a",
  signedIn: true,
  rows: new Map<string, DirectoryEntry>(),
  env: { DATABASE_URL: "postgres://test" },
}));

vi.mock("../../env", () => ({ env: state.env }));
vi.mock("@kaipu/infra-db/client", () => ({ createDatabaseClient: () => ({}) }));
vi.mock("../../lib/auth", () => ({
  auth: {
    api: {
      getSession: async () =>
        state.signedIn
          ? {
              user: { id: state.userId, email: "a@b.c", emailVerified: true },
              session: { id: "s1" },
            }
          : null,
    },
  },
}));
vi.mock("@kaipu/infra-db/repositories", async () => {
  const domain = await import("@kaipu/domain/schemas");
  const key = (u: string, w: string) => `${u}/${w}`;
  return {
    WorkspaceDirectoryRepository: class {
      async list(userId: string) {
        return [...state.rows.entries()]
          .filter(([k]) => k.startsWith(`${userId}/`))
          .map(([, v]) => v);
      }
      async upsert(userId: string, w: string, input: PublishEntryInput, now: Date) {
        const prev = state.rows.get(key(userId, w));
        const count = (await this.list(userId)).length;
        if (!prev && count >= domain.DIRECTORY_MAX_ENTRIES) throw new domain.DirectoryLimitError();
        const { seenOn, ...fields } = input;
        let next: DirectoryEntry = {
          workspaceId: w,
          ...fields,
          seenOn: prev?.seenOn ?? [],
          publishedAt: prev?.publishedAt ?? now,
          updatedAt: now,
        };
        if (seenOn) next = { ...next, seenOn: domain.mergeSeenOn(next.seenOn, seenOn, now) };
        state.rows.set(key(userId, w), next);
        return next;
      }
      async update(userId: string, w: string, input: RefreshEntryInput, now: Date) {
        const prev = state.rows.get(key(userId, w));
        if (!prev) return null;
        const { seenOn, ...fields } = input;
        let next = { ...prev, ...fields, updatedAt: now };
        if (seenOn) next = { ...next, seenOn: domain.mergeSeenOn(next.seenOn, seenOn, now) };
        state.rows.set(key(userId, w), next);
        return next;
      }
      async delete(userId: string, w: string) {
        state.rows.delete(key(userId, w));
      }
      async removeSeenOn(userId: string, w: string, installationId: string, now: Date) {
        const prev = state.rows.get(key(userId, w));
        if (!prev) return null;
        const next = {
          ...prev,
          seenOn: prev.seenOn.filter((l) => l.installationId !== installationId),
          updatedAt: now,
        };
        state.rows.set(key(userId, w), next);
        return next;
      }
    },
  };
});

const { workspaceDirectoryRouter: r } = await import("./workspace-directory.router");
const context = { headers: new Headers() };

const W = "11111111-1111-4111-8111-111111111111";
const drive = {
  kind: "cloud-folder",
  provider: "google-drive",
  account: "you@company.com",
  root: "My Drive",
  folder: "folder1/kaipu-assets",
} as const;
const body = { name: "Work", color: "sky", initials: "WK", connection: drive } as const;
const laptop = { installationId: "laptop-0001", label: "Laptop 1" };

describe("workspace directory router", () => {
  beforeEach(() => {
    state.userId = "user-a";
    state.signedIn = true;
    state.rows.clear();
  });

  it("rejects every route with UNAUTHORIZED when there is no session, and stores nothing", async () => {
    state.signedIn = false;
    const calls = [
      () => call(r.list, undefined, { context }),
      () => call(r.put, { workspaceId: W, ...body }, { context }),
      () => call(r.patch, { workspaceId: W, name: "x" }, { context }),
      () => call(r.remove, { workspaceId: W }, { context }),
      () =>
        call(
          r.removeSeenOn,
          { workspaceId: W, installationId: laptop.installationId },
          { context },
        ),
    ];
    for (const run of calls) {
      await expect(run()).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    }
    expect(state.rows.size).toBe(0);
  });

  it("scopes every operation by the session user, even with the same workspaceId", async () => {
    await call(r.put, { workspaceId: W, ...body, name: "A's" }, { context });
    state.userId = "user-b";
    expect((await call(r.list, undefined, { context })).data?.entries).toEqual([]);
    await expect(
      call(r.patch, { workspaceId: W, name: "hijack" }, { context }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await call(r.remove, { workspaceId: W }, { context });
    await expect(
      call(r.removeSeenOn, { workspaceId: W, installationId: laptop.installationId }, { context }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await call(r.put, { workspaceId: W, ...body, name: "B's" }, { context });

    state.userId = "user-a";
    const mine = (await call(r.list, undefined, { context })).data?.entries;
    expect(mine).toHaveLength(1);
    expect(mine?.[0]?.name).toBe("A's");
  });

  it("PUT twice leaves one entry with the fields replaced", async () => {
    await call(r.put, { workspaceId: W, ...body, seenOn: laptop }, { context });
    await call(r.put, { workspaceId: W, ...body, name: "Renamed", color: "mint" }, { context });
    const entries = (await call(r.list, undefined, { context })).data?.entries ?? [];
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ name: "Renamed", color: "mint" });
    expect(entries[0]?.seenOn).toHaveLength(1);
  });

  it("PATCH on a missing entry is a 404 and creates nothing", async () => {
    await expect(
      call(r.patch, { workspaceId: W, name: "x", seenOn: laptop }, { context }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect((await call(r.list, undefined, { context })).data?.entries).toEqual([]);
  });

  it("PATCH updates fields and refreshes this installation's line", async () => {
    await call(r.put, { workspaceId: W, ...body, seenOn: laptop }, { context });
    const res = await call(
      r.patch,
      { workspaceId: W, name: "New", seenOn: { ...laptop, label: "Laptop one" } },
      { context },
    );
    expect(res.data?.name).toBe("New");
    expect(res.data?.seenOn).toHaveLength(1);
    expect(res.data?.seenOn[0]?.label).toBe("Laptop one");
  });

  it("DELETE removes the entry and is idempotent", async () => {
    await call(r.put, { workspaceId: W, ...body }, { context });
    await call(r.remove, { workspaceId: W }, { context });
    await call(r.remove, { workspaceId: W }, { context });
    expect((await call(r.list, undefined, { context })).data?.entries).toEqual([]);
  });

  it("DELETE of a seenOn line removes only that installation", async () => {
    await call(r.put, { workspaceId: W, ...body, seenOn: laptop }, { context });
    await call(
      r.patch,
      { workspaceId: W, seenOn: { installationId: "desktop-0002", label: "Desk" } },
      { context },
    );
    const res = await call(
      r.removeSeenOn,
      { workspaceId: W, installationId: laptop.installationId },
      { context },
    );
    expect(res.data?.seenOn.map((l) => l.installationId)).toEqual(["desktop-0002"]);
  });

  it("refuses a new entry past the cap with a 409", async () => {
    for (let i = 0; i < DIRECTORY_MAX_ENTRIES; i++) {
      const id = `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
      await call(r.put, { workspaceId: id, ...body }, { context });
    }
    await expect(call(r.put, { workspaceId: W, ...body }, { context })).rejects.toMatchObject({
      code: "CONFLICT",
    });
    await call(
      r.put,
      { workspaceId: "00000000-0000-4000-8000-000000000000", ...body, name: "again" },
      { context },
    );
  });

  it.each([
    ["an absolute folder", { connection: { ...drive, folder: "/Users/me/Drive" } }],
    ["a .. folder", { connection: { ...drive, folder: "a/../../etc" } }],
    ["an unknown provider", { connection: { ...drive, provider: "dropbox" } }],
  ])("rejects %s with a 400 and stores nothing", async (_n, patch) => {
    await expect(
      call(r.put, { workspaceId: W, ...body, ...patch } as never, { context }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(state.rows.size).toBe(0);
  });
});
