import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ fetch: vi.fn() }));
vi.mock("@tanstack/react-start/server-entry", () => ({
  default: { fetch: mocks.fetch },
}));
import server from "./server";

const SECURITY_HEADERS = {
  "content-security-policy": "frame-ancestors 'none'",
  "x-frame-options": "DENY",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
};

describe("ops server", () => {
  beforeEach(() => vi.clearAllMocks());

  it("sets security headers on an HTML answer and keeps its body", async () => {
    mocks.fetch.mockResolvedValue(
      new Response("<!doctype html><html></html>", { headers: { "content-type": "text/html" } }),
    );
    const response = await server.fetch(new Request("https://ops.kaipu.app/"));
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
      expect(response.headers.get(name), name).toBe(value);
    }
    expect(response.headers.get("content-type")).toBe("text/html");
    expect(await response.text()).toBe("<!doctype html><html></html>");
  });

  it("sets security headers on an API answer and keeps status and body", async () => {
    mocks.fetch.mockResolvedValue(
      Response.json(
        { code: "FORBIDDEN", message: "denied" },
        { status: 403, headers: { "cache-control": "no-store" } },
      ),
    );
    const response = await server.fetch(
      new Request("https://ops.kaipu.app/api/auth/features/config"),
    );
    expect(response.status).toBe(403);
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
      expect(response.headers.get(name), name).toBe(value);
    }
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ code: "FORBIDDEN", message: "denied" });
  });
});
