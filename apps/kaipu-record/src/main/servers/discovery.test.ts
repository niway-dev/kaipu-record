// Against a real HTTP server on this computer: redirects, size and time limits are the client's.
import {
  createServer,
  type IncomingHttpHeaders,
  type RequestListener,
  type Server,
} from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchServerDiscovery } from "./discovery";

const DOCUMENT = {
  product: "kaipu",
  protocolVersion: 1,
  name: "Studio",
  webUrl: "https://web.studio.example/",
  authMethods: { emailPassword: true, google: false, passwordReset: true },
  signup: "allowlist",
  capabilities: { cloudUploads: true, workspaceDirectory: false },
};

const servers: Server[] = [];

async function listen(handler: RequestListener): Promise<string> {
  const server = createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

/** Answers every request with the same body. */
function answering(body: string, status = 200): Promise<string> {
  return listen((_req, res) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(body);
  });
}

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.closeAllConnections();
          server.close(() => resolve());
        }),
    ),
  );
});

describe("fetchServerDiscovery", () => {
  it("reads the document and keeps only the web app's origin", async () => {
    const seen: Array<{ url: string | undefined; headers: IncomingHttpHeaders }> = [];
    const origin = await listen((req, res) => {
      seen.push({ url: req.url, headers: req.headers });
      res.end(JSON.stringify(DOCUMENT));
    });

    expect(await fetchServerDiscovery(origin)).toEqual({
      ok: true,
      discovery: { ...DOCUMENT, webUrl: "https://web.studio.example" },
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]!.url).toBe("/.well-known/kaipu.json");
    expect(seen[0]!.headers.authorization).toBeUndefined();
    expect(seen[0]!.headers.cookie).toBeUndefined();
  });

  it("refuses a redirect to another origin, names it, and never calls it", async () => {
    let calls = 0;
    const elsewhere = await listen((_req, res) => {
      calls += 1;
      res.end(JSON.stringify(DOCUMENT));
    });
    const origin = await listen((_req, res) => {
      res.writeHead(302, { location: `${elsewhere}/.well-known/kaipu.json` });
      res.end();
    });

    expect(await fetchServerDiscovery(origin)).toEqual({
      ok: false,
      reason: "redirected",
      redirectOrigin: elsewhere,
    });
    expect(calls).toBe(0);
  });

  it("follows a redirect that stays on the same origin", async () => {
    const origin = await listen((req, res) => {
      if (req.url === "/.well-known/kaipu.json") {
        res.writeHead(301, { location: "/discovery.json" });
        res.end();
      } else res.end(JSON.stringify(DOCUMENT));
    });
    expect(await fetchServerDiscovery(origin)).toMatchObject({ ok: true });
  });

  it("gives up on a redirect loop", async () => {
    const origin = await listen((_req, res) => {
      res.writeHead(302, { location: "/.well-known/kaipu.json" });
      res.end();
    });
    expect(await fetchServerDiscovery(origin)).toEqual({ ok: false, reason: "not-kaipu" });
  });

  it("stops reading an answer over the size limit, though it starts as a valid document", async () => {
    const origin = await answering(JSON.stringify({ ...DOCUMENT, padding: "x".repeat(70_000) }));
    expect(await fetchServerDiscovery(origin)).toEqual({ ok: false, reason: "not-kaipu" });
    expect(await fetchServerDiscovery(origin, { maxBytes: 100_000 })).toMatchObject({ ok: true });
  });

  it("gives up on a server that does not finish answering in time", async () => {
    const origin = await listen((_req, res) => {
      res.writeHead(200);
      res.write("{");
    });
    expect(await fetchServerDiscovery(origin, { timeoutMs: 150 })).toEqual({
      ok: false,
      reason: "no-connection",
    });
  });

  it.each([
    "javascript:alert(1)",
    "file:///etc/hosts",
    "data:application/json,{}",
    "http://[not-an-address",
  ])("says a redirect to %s is not Kaipu", async (location) => {
    const origin = await listen((_req, res) => {
      res.writeHead(302, { location });
      res.end();
    });
    expect(await fetchServerDiscovery(origin)).toEqual({ ok: false, reason: "not-kaipu" });
  });

  // An https server, answered by a stub: this computer has no certificate to serve one.
  it.each([
    ["http://localhost:3000", false],
    ["http://127.0.0.1:3000", false],
    ["https://web.studio.example", true],
  ])("an https server with the web address %s is accepted: %s", async (webUrl, accepted) => {
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ ...DOCUMENT, webUrl })));
    try {
      const result = await fetchServerDiscovery("https://studio.example.com");
      expect(result.ok).toBe(accepted);
      if (!result.ok) expect(result.reason).toBe("not-kaipu");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("says a newer protocol before judging the rest of the document", async () => {
    const origin = await answering(JSON.stringify({ product: "kaipu", protocolVersion: 2 }));
    expect(await fetchServerDiscovery(origin)).toEqual({ ok: false, reason: "newer-protocol" });
  });

  it.each([
    ["a web page", "<!doctype html>", 200],
    ["another product", JSON.stringify({ ...DOCUMENT, product: "other" }), 200],
    ["a document with a field missing", JSON.stringify({ ...DOCUMENT, capabilities: {} }), 200],
    [
      "a web address that is plain http",
      JSON.stringify({ ...DOCUMENT, webUrl: "http://web.studio.example" }),
      200,
    ],
    ["a missing page", "not found", 404],
  ])("says %s is not Kaipu", async (_what, body, status) => {
    const origin = await answering(body, status);
    expect(await fetchServerDiscovery(origin)).toEqual({ ok: false, reason: "not-kaipu" });
  });

  it("says no connection when the server fails or nothing listens", async () => {
    const failing = await answering("down", 503);
    expect(await fetchServerDiscovery(failing)).toEqual({ ok: false, reason: "no-connection" });

    const closed = await answering("{}");
    servers.at(-1)!.close();
    expect(await fetchServerDiscovery(closed)).toEqual({ ok: false, reason: "no-connection" });
  });
});
