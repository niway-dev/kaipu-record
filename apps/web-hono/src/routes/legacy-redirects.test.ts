// @vitest-environment node
/** The addresses the website's own account pages had, now pages of the Kaipu Cloud app. */
import { describe, expect, it, vi } from "vitest";

const start = vi.hoisted(() => vi.fn(async () => new Response("the website")));

vi.mock("@tanstack/react-start/server-entry", () => ({
  default: { fetch: start },
  createServerEntry: <T>(entry: T) => entry,
}));
vi.mock("@/env/server", () => ({ env: { KAIPU_API_URL: "https://cloud.convex.site" } }));

const { default: server } = await import("../server");

const ask = (path: string, method = "GET") =>
  server.fetch(new Request(`https://kaipu.app${path}`, { method }));

describe("legacy paths", () => {
  it.each([
    ["/dashboard", "/videos"],
    ["/dashboard/", "/videos"],
    ["/dashboard/recordings", "/videos"],
    ["/recordings", "/videos"],
    ["/recordings?page=2", "/videos"],
    ["/dashboard/profile", "/account"],
    ["/dashboard/settings", "/account/storage"],
  ])("%s redirects to %s", async (from, to) => {
    for (const method of ["GET", "HEAD"]) {
      const response = await ask(from, method);
      expect(response.status).toBe(302);
      expect(response.headers.get("location")).toBe(to);
    }
  });

  it.each(["/dashboards", "/dashboard/unknown", "/recordingsX", "/constructor"])(
    "%s is not one of them",
    async (path) => {
      expect((await ask(path)).status).toBe(200);
    },
  );
});
