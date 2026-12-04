import { afterEach, describe, expect, it, vi } from "vitest";
import {
  deleteDirectoryEntry,
  deleteSeenOn,
  listDirectory,
  patchDirectoryEntry,
  putDirectoryEntry,
  type WireEntryBody,
} from "./workspace-directory-client";

const config = { serverUrl: "http://localhost:3000" };
const body: WireEntryBody = {
  name: "Work",
  color: "blue",
  initials: "WK",
  connection: { kind: "local" },
  seenOn: { installationId: "inst-1", label: "MacBook Pro · macOS" },
};

function ok(data: unknown = null, status = 200): Response {
  return new Response(JSON.stringify({ data, error: null }), { status });
}

describe("workspace directory client", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("PUTs the entry with the bearer token", async () => {
    const fetchMock = vi.fn().mockResolvedValue(ok({}));
    vi.stubGlobal("fetch", fetchMock);
    await putDirectoryEntry(config, "tok", "w-1", body);
    const [url, init] = fetchMock.mock.calls[0]! as [string, RequestInit];
    expect(url).toBe("http://localhost:3000/api/v1/workspace-directory/w-1");
    expect(init.method).toBe("PUT");
    expect((init.headers as Record<string, string>)["Authorization"]).toBe("Bearer tok");
    expect(JSON.parse(init.body as string)).toEqual(body);
  });

  it("encodes the workspace id into the path", async () => {
    const fetchMock = vi.fn().mockResolvedValue(ok({}));
    vi.stubGlobal("fetch", fetchMock);
    await deleteDirectoryEntry(config, "tok", "a/b");
    expect((fetchMock.mock.calls[0]! as [string])[0]).toContain("/workspace-directory/a%2Fb");
  });

  it("PATCH says gone on 404 and ok otherwise", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(new Response("{}", { status: 404 })));
    await expect(patchDirectoryEntry(config, "tok", "w-1", body)).resolves.toBe("gone");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(ok({})));
    await expect(patchDirectoryEntry(config, "tok", "w-1", body)).resolves.toBe("ok");
  });

  it("DELETE of an entry that is already gone is fine; seen-on hits its own path", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response("{}", { status: 404 }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(deleteDirectoryEntry(config, "tok", "w-1")).resolves.toBeUndefined();
    await deleteSeenOn(config, "tok", "w-1", "inst-1");
    const [url, init] = fetchMock.mock.calls[1]! as [string, RequestInit];
    expect(url).toBe("http://localhost:3000/api/v1/workspace-directory/w-1/seen-on/inst-1");
    expect(init.method).toBe("DELETE");
  });

  it("rejects with unauthorized on 401 and an error on other failures", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(new Response("{}", { status: 401 })));
    await expect(putDirectoryEntry(config, "tok", "w-1", body)).rejects.toEqual({
      kind: "unauthorized",
    });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(new Response("{}", { status: 500 })));
    await expect(patchDirectoryEntry(config, "tok", "w-1", body)).rejects.toThrow(/500/);
  });

  it("lists entries and cleans their seen-on lines", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValueOnce(
        ok({
          entries: [
            {
              workspaceId: "w-1",
              name: "Work",
              color: "blue",
              initials: "WK",
              connection: { kind: "local" },
              seenOn: [
                {
                  installationId: "inst-1",
                  label: "Mac",
                  lastSeenAt: "2026-12-01T00:00:00Z",
                },
              ],
              publishedAt: "2026-12-01T00:00:00Z",
              updatedAt: "2026-12-01T00:00:00Z",
            },
            { workspaceId: "w-2", seenOn: null },
          ],
        }),
      ),
    );
    const entries = await listDirectory(config, "tok");
    expect(entries.map((e) => e.workspaceId)).toEqual(["w-1", "w-2"]);
    expect(entries[0]!.seenOn[0]!.installationId).toBe("inst-1");
    expect(entries[1]!.seenOn).toEqual([]);
  });

  it("rejects the whole list when a row has no workspace id, and accepts an empty one", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(
          ok({ entries: [{ workspaceId: "w-1", seenOn: [] }, { nope: true }] }),
        )
        .mockResolvedValueOnce(ok({ entries: [] })),
    );
    await expect(listDirectory(config, "tok")).rejects.toThrow(/invalid/);
    await expect(listDirectory(config, "tok")).resolves.toEqual([]);
  });
});
