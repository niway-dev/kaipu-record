import { describe, expect, it, vi } from "vitest";

const { read } = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock("cloudflare:workers", () => ({ WorkerEntrypoint: class {}, env: {} }));
vi.mock("./env", () => ({ env: { CORS_ORIGIN: [] }, opsFlags: { read } }));
vi.mock("./lib/auth", () => ({ auth: { handler: vi.fn(), api: { getSession: vi.fn() } } }));
vi.mock("./user-directory", () => ({ UserDirectory: class {} }));
vi.mock("./router", async () => ({
  appRouter: { flags: (await import("./modules/flags/flags.router")).flagsRouter },
}));

describe("GET /api/v1/flags", () => {
  it("is never kept by a shared cache, because it depends on who is signed in", async () => {
    read.mockResolvedValue({ "synced-workspaces": "on" });
    const { default: app } = await import("./index");
    const res = await app.request("/api/v1/flags");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ data: { flags: { "synced-workspaces": "on" } } });
    expect(res.headers.get("cache-control")).toBe("private, no-store");
  });
});
