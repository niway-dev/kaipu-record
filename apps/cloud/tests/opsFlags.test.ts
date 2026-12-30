/** `GET /api/v1/flags`: what the ops panel decided, asked over HTTP. */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { OPS_FLAGS_TIMEOUT_MS } from "../convex/lib/opsFlags";
import { api, data, signedIn } from "./apiClient";
import { deployment, network, setupTestDeployment } from "./helpers";

setupTestDeployment();

const SECRET = "ops-secret-ops-secret-ops-secret-01";
const NONE = { available: false, flags: {} };

interface Asked {
  url: URL;
  init: RequestInit;
}

let asked: Asked[] = [];
let ops: () => Promise<Response>;

beforeEach(() => {
  asked = [];
  ops = async () => Response.json({ "synced-workspaces": "on", "workspace-directory": "off" });
  vi.stubEnv("OPS_URL", "https://ops.example.test/");
  vi.stubEnv("OPS_API_SECRET", SECRET);
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init: RequestInit = {}) => {
    asked.push({ url: new URL(String(input)), init });
    return ops();
  });
});

describe("flags from ops", () => {
  it("passes on what ops decided, asking as signed out without a session", async () => {
    const t = deployment();

    const response = await api(t, "/flags");

    expect(await data(response)).toEqual({
      available: true,
      flags: { "synced-workspaces": "on", "workspace-directory": "off" },
    });
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(asked).toHaveLength(1);
    expect(asked[0]!.url.href).toBe("https://ops.example.test/internal/flag-decisions");
    expect(new Headers(asked[0]!.init.headers).get("authorization")).toBe(`Bearer ${SECRET}`);
    expect(asked[0]!.init.redirect).toBe("manual");
  });

  it("names the signed-in account, by bearer or cookie, until it signs out", async () => {
    const t = deployment();
    const ada = await signedIn(t, "ada@example.com");

    await ada.call("/flags");
    await ada.browserCall("/flags");
    await ada.client.call("/sign-out", { body: {} });
    await ada.call("/flags");
    await api(t, "/flags", { headers: { authorization: `Bearer ${ada.token.split(".")[0]}` } });

    expect(asked.map((call) => call.url.searchParams.get("userId"))).toEqual([
      ada.userId,
      ada.userId,
      null,
      null,
    ]);
  });

  it.each([
    ["no OPS_URL", { OPS_URL: "" }],
    ["no OPS_API_SECRET", { OPS_API_SECRET: "" }],
    ["a short secret", { OPS_API_SECRET: "short" }],
    ["a URL that is not one", { OPS_URL: "ops.example.test" }],
    ["plain http to another machine", { OPS_URL: "http://ops.example.test" }],
    ["a path", { OPS_URL: "https://ops.example.test/panel" }],
    ["a query", { OPS_URL: "https://ops.example.test?a=1" }],
    ["a bare ?", { OPS_URL: "https://ops.example.test?" }],
    ["a fragment", { OPS_URL: "https://ops.example.test#a" }],
    ["a bare #", { OPS_URL: "https://ops.example.test/#" }],
    ["a user and password", { OPS_URL: "https://ada:hunter2@ops.example.test" }],
  ])("decides nothing, and asks nothing, with %s", async (_name, env) => {
    const t = deployment();
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);

    expect(await data(await api(t, "/flags"))).toEqual(NONE);
    expect(asked).toEqual([]);
  });

  it("builds the request from the origin, plain http on this machine included", async () => {
    const t = deployment();
    vi.stubEnv("OPS_URL", "HTTP://LocalHost:3002");

    await api(t, "/flags");

    expect(asked.map((call) => call.url.href)).toEqual([
      "http://localhost:3002/internal/flag-decisions",
    ]);
  });

  it("warns about a bad OPS_URL once, without its value", async () => {
    vi.stubEnv("OPS_URL", "https://ada:hunter2@ops.example.test");
    // A fresh module: the cases above have warned already.
    vi.resetModules();
    const { getOpsLink } = await import("../convex/lib/env");

    expect([getOpsLink(), getOpsLink(), getOpsLink()]).toEqual([null, null, null]);

    const complaints = network.logs.filter((line) => line.includes("OPS_URL"));
    expect(complaints).toHaveLength(1);
    expect(complaints[0]).not.toContain("hunter2");
  });

  it.each<[string, () => Promise<Response>]>([
    ["a 401", async () => Response.json({}, { status: 401 })],
    ["a 500", async () => new Response("down", { status: 500 })],
    ["a redirect", async () => Response.redirect("https://login.example.test", 302)],
    ["invalid JSON", async () => new Response("<html>")],
    ["another shape", async () => Response.json({ "synced-workspaces": true })],
    ["a list", async () => Response.json(["on"])],
    [
      "a network error",
      async () => {
        throw new TypeError("no route to https://ops.example.test/?userId=secret-user");
      },
    ],
  ])("decides nothing on %s", async (_name, answer) => {
    const t = deployment();
    ops = answer;

    expect(await data(await api(t, "/flags"))).toEqual(NONE);
    expect(network.logs.join("\n")).not.toContain("secret-user");
    expect(network.logs.join("\n")).not.toContain(SECRET);
  });

  it("gives ops 1.5 seconds", async () => {
    const t = deployment();
    ops = () => new Promise<Response>(() => {});
    expect(OPS_FLAGS_TIMEOUT_MS).toBe(1_500);
    const started = performance.now();

    const answer = await data(await api(t, "/flags"));

    expect(answer).toEqual(NONE);
    expect(performance.now() - started).toBeGreaterThanOrEqual(OPS_FLAGS_TIMEOUT_MS - 50);
    expect(asked[0]!.init.signal?.aborted).toBe(true);
  });

  it("counts a slow body against the same time", async () => {
    const t = deployment();
    ops = async () => new Response(new ReadableStream({ start() {} }));

    expect(await data(await api(t, "/flags"))).toEqual(NONE);
  });
});
