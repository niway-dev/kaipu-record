import { beforeEach, describe, expect, it, vi } from "vitest";

const repo = vi.hoisted(() => ({
  search: vi.fn(async () => [{ id: "u1", email: "ana@example.com", name: "Ana" }]),
  findByEmail: vi.fn(async () => null),
  findByIds: vi.fn(async () => []),
}));

vi.mock("cloudflare:workers", () => ({ WorkerEntrypoint: class {} }));
vi.mock("./env", () => ({ env: { DATABASE_URL: "postgres://unused" } }));
vi.mock("@kaipu/infra-db/client", () => ({ createDatabaseClient: () => ({}) }));
vi.mock("@kaipu/infra-db/repositories", () => ({
  UserDirectoryRepository: class {
    search = repo.search;
    findByEmail = repo.findByEmail;
    findByIds = repo.findByIds;
  },
}));

const { UserDirectory } = await import("./user-directory");
const directory = new (UserDirectory as unknown as new () => InstanceType<typeof UserDirectory>)();

describe("UserDirectory", () => {
  beforeEach(() => vi.clearAllMocks());

  it("searches trimmed text and caps the answer", async () => {
    expect(await directory.search("  ana ")).toEqual([
      { id: "u1", email: "ana@example.com", name: "Ana" },
    ]);
    expect(repo.search).toHaveBeenCalledWith("ana", 10);
  });

  it.each(["", "   ", " a "])("does not list accounts for %j", async (text) => {
    expect(await directory.search(text)).toEqual([]);
    expect(repo.search).not.toHaveBeenCalled();
  });

  it("looks an email up the way Better Auth stores it", async () => {
    await directory.findByEmail(" Ana@Example.com ");
    expect(repo.findByEmail).toHaveBeenCalledWith("ana@example.com");
  });

  it("has no HTTP handler", () => {
    expect("fetch" in UserDirectory.prototype).toBe(false);
  });
});
