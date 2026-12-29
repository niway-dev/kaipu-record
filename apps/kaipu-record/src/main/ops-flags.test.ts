import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadOpsFlags } from "./ops-flags";

let folder: string;
let file: string;
const fetchMock = vi.fn<typeof fetch>();

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "kaipu-ops-flags-"));
  file = join(folder, "ops-flags.json");
  vi.stubGlobal("fetch", fetchMock);
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(async () => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  fetchMock.mockReset();
  await rm(folder, { recursive: true, force: true });
});

const answer = (data: unknown) => Response.json({ data, error: null });
const load = (waitMs?: number) => loadOpsFlags({ serverUrl: "https://api.test/", file, waitMs });
const saved = async (): Promise<unknown> => JSON.parse(await readFile(file, "utf8"));
const save = (flags: unknown) => writeFile(file, JSON.stringify(flags));

describe("loadOpsFlags", () => {
  it("uses the API's answer, saves it and drops flags it does not know", async () => {
    await save({ "workspace-directory": "on" });
    fetchMock.mockResolvedValue(
      answer({ available: true, flags: { "synced-workspaces": "off", "from-the-future": "on" } }),
    );
    expect(await load()).toEqual({ "synced-workspaces": "off" });
    expect(fetchMock.mock.calls[0]?.[0]).toBe("https://api.test/api/v1/flags");
    await vi.waitFor(async () => expect(await saved()).toEqual({ "synced-workspaces": "off" }));
  });

  it("forgets a saved decision once ops leaves the flag undecided", async () => {
    await save({ "synced-workspaces": "on" });
    fetchMock.mockResolvedValue(answer({ available: true, flags: {} }));
    expect(await load()).toEqual({});
    await vi.waitFor(async () => expect(await saved()).toEqual({}));
  });

  it.each([
    ["ops could not be read", () => Promise.resolve(answer({ available: false, flags: {} }))],
    ["the network fails", () => Promise.reject(new TypeError("fetch failed"))],
    ["an older API has no such route", () => Promise.resolve(new Response("", { status: 404 }))],
    ["the answer is not JSON", () => Promise.resolve(new Response("<html>"))],
    ["the answer has no data", () => Promise.resolve(answer(null))],
    ["the answer has no flags", () => Promise.resolve(answer({ available: true }))],
  ])("keeps the last saved answer when %s", async (_case, respond) => {
    await save({ "synced-workspaces": "on" });
    fetchMock.mockImplementation(respond);
    expect(await load()).toEqual({ "synced-workspaces": "on" });
    expect(await saved()).toEqual({ "synced-workspaces": "on" });
  });

  it("decides nothing offline with no saved answer, or an unreadable one", async () => {
    fetchMock.mockRejectedValue(new TypeError("fetch failed"));
    expect(await load()).toEqual({});
    await writeFile(file, "{oops");
    expect(await load()).toEqual({});
  });

  it("does not hold the launch for a slow API, and saves the late answer for the next one", async () => {
    await save({ "synced-workspaces": "on" });
    let respond!: (response: Response) => void;
    fetchMock.mockReturnValue(new Promise((resolve) => (respond = resolve)));
    expect(await load(10)).toEqual({ "synced-workspaces": "on" });

    respond(answer({ available: true, flags: { "synced-workspaces": "off" } }));
    await vi.waitFor(async () => expect(await saved()).toEqual({ "synced-workspaces": "off" }));
  });
});
