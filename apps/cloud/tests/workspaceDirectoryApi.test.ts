/** The directory routes: the cases of the old server's router test, over HTTP and real tables. */
import { DIRECTORY_MAX_ENTRIES, type DirectoryEntry } from "@kaipu/domain/schemas";
import { describe, expect, it } from "vitest";

import { internal } from "../convex/_generated/api";
import { api, data, signedIn } from "./apiClient";
import { deployment, setupTestDeployment, type Deployment } from "./helpers";

setupTestDeployment();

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

type Account = Awaited<ReturnType<typeof signedIn>>;

const path = `/workspace-directory/${W}`;
const put = (account: Account, extra: object = {}) =>
  account.call(path, { method: "PUT", body: { ...body, ...extra } });
const patch = (account: Account, fields: object) =>
  account.call(path, { method: "PATCH", body: fields });
const remove = (account: Account) => account.call(path, { method: "DELETE" });
const removeSeenOn = (account: Account) =>
  account.call(`${path}/seen-on/${laptop.installationId}`, { method: "DELETE" });
const entries = async (account: Account) =>
  (await data<{ entries: DirectoryEntry[] }>(await account.call("/workspace-directory"))).entries;
const stored = (t: Deployment) =>
  t.run((ctx) => ctx.db.query("workspaceDirectoryEntries").collect());

describe("workspace directory routes", () => {
  it("rejects every route without a session, and stores nothing", async () => {
    const t = deployment();
    const calls: [string, string, object?][] = [
      ["GET", "/workspace-directory"],
      ["PUT", path, body],
      ["PATCH", path, { name: "x" }],
      ["DELETE", path],
      ["DELETE", `${path}/seen-on/${laptop.installationId}`],
    ];

    for (const [method, route, payload] of calls) {
      const response = await api(t, route, { method, body: payload });
      expect(response.status, `${method} ${route}`).toBe(401);
    }
    expect(await stored(t)).toEqual([]);
  });

  it("scopes every operation by the session user, even with the same workspaceId", async () => {
    const t = deployment();
    const a = await signedIn(t, "a@example.com");
    const b = await signedIn(t, "b@example.com");
    expect((await put(a, { name: "A's" })).status).toBe(200);

    expect(await entries(b)).toEqual([]);
    expect((await patch(b, { name: "hijack" })).status).toBe(404);
    expect((await remove(b)).status).toBe(200);
    expect((await removeSeenOn(b)).status).toBe(404);
    await put(b, { name: "B's" });

    expect((await entries(a)).map((entry) => entry.name)).toEqual(["A's"]);
  });

  it("PUT twice leaves one entry with the fields replaced", async () => {
    const t = deployment();
    const ada = await signedIn(t, "ada@example.com");
    await put(ada, { seenOn: laptop });
    await put(ada, { name: "Renamed", color: "mint" });

    const [entry, ...others] = await entries(ada);

    expect(others).toEqual([]);
    expect(entry).toMatchObject({ workspaceId: W, name: "Renamed", color: "mint" });
    expect(entry?.seenOn).toHaveLength(1);
  });

  it("PATCH on a missing entry is a 404 and creates nothing", async () => {
    const t = deployment();
    const ada = await signedIn(t, "ada@example.com");

    expect((await patch(ada, { name: "x", seenOn: laptop })).status).toBe(404);
    expect(await entries(ada)).toEqual([]);
  });

  it("PATCH updates fields and refreshes this installation's line", async () => {
    const t = deployment();
    const ada = await signedIn(t, "ada@example.com");
    await put(ada, { seenOn: laptop });

    const response = await patch(ada, {
      name: "New",
      seenOn: { ...laptop, label: "Laptop one" },
    });

    const entry = await data<DirectoryEntry>(response);
    expect(entry.name).toBe("New");
    expect(entry.seenOn).toHaveLength(1);
    expect(entry.seenOn[0]?.label).toBe("Laptop one");
  });

  it("DELETE removes the entry and is idempotent", async () => {
    const t = deployment();
    const ada = await signedIn(t, "ada@example.com");
    await put(ada);

    expect((await remove(ada)).status).toBe(200);
    expect((await remove(ada)).status).toBe(200);
    expect(await entries(ada)).toEqual([]);
  });

  it("DELETE of a seenOn line removes only that installation", async () => {
    const t = deployment();
    const ada = await signedIn(t, "ada@example.com");
    await put(ada, { seenOn: laptop });
    await patch(ada, { seenOn: { installationId: "desktop-0002", label: "Desk" } });

    const entry = await data<DirectoryEntry>(await removeSeenOn(ada));

    expect(entry.seenOn.map((line) => line.installationId)).toEqual(["desktop-0002"]);
  });

  it("refuses a new entry past the cap with a 409, and still updates an existing one", async () => {
    const t = deployment();
    const ada = await signedIn(t, "ada@example.com");
    const id = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
    for (let i = 0; i < DIRECTORY_MAX_ENTRIES; i++) {
      await t.mutation(internal.workspaceDirectory.upsert, {
        userId: ada.userId,
        workspaceId: id(i),
        ...body,
      });
    }

    expect((await put(ada)).status).toBe(409);
    const again = await ada.call(`/workspace-directory/${id(0)}`, {
      method: "PUT",
      body: { ...body, name: "again" },
    });
    expect(again.status).toBe(200);
    expect(await entries(ada)).toHaveLength(DIRECTORY_MAX_ENTRIES);
  });

  it.each([
    ["an absolute folder", { connection: { ...drive, folder: "/Users/me/Drive" } }],
    ["a .. folder", { connection: { ...drive, folder: "a/../../etc" } }],
    ["an unknown provider", { connection: { ...drive, provider: "dropbox" } }],
    ["an unknown field", { userId: "someone-else" }],
  ])("rejects %s with a 400 and stores nothing", async (_name, extra) => {
    const t = deployment();
    const ada = await signedIn(t, "ada@example.com");

    expect((await put(ada, extra)).status).toBe(400);
    expect(await stored(t)).toEqual([]);
  });
});
