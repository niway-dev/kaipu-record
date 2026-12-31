// @vitest-environment node
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { gzipSync } from "node:zlib";
import { CLIENT_ADDRESS_HEADER, PROXY_SECRET_HEADER } from "@kaipu/domain/constants";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createProxyHandler, type ProxyOptions } from "./proxy-handler";

const SECRET = "s".repeat(32);

function proxyWith(
  upstream: () => Response | Promise<Response> = () => new Response("ok"),
  options: Partial<ProxyOptions> = {},
) {
  const fetchFn = vi.fn(async (_request: Request) => upstream());
  const handler = createProxyHandler({
    backendUrl: "https://backend.convex.site",
    fetchFn,
    ...options,
  });
  return { handler, fetchFn, sent: () => fetchFn.mock.calls[0]![0] };
}

/** What `fetch` can hand back where the status allows no body. */
function withEmptyStreamBody(status: number, headers: HeadersInit) {
  const response = new Response(null, { status, headers });
  Object.defineProperty(response, "body", { value: new ReadableStream() });
  return response;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("what goes to the backend", () => {
  it("keeps path, query, method and body, and does not follow redirects", async () => {
    const { handler, sent } = proxyWith();
    await handler(
      new Request("https://kaipu.app/api/auth/sign-in/email?x=1", {
        method: "POST",
        body: "payload",
      }),
    );
    expect(sent().url).toBe("https://backend.convex.site/api/auth/sign-in/email?x=1");
    expect(sent().method).toBe("POST");
    expect(sent().redirect).toBe("manual");
    expect(await sent().text()).toBe("payload");
  });

  it("keeps the headers the backend's checks and the desktop rely on", async () => {
    const { handler, sent } = proxyWith();
    const kept = {
      origin: "https://kaipu.app",
      authorization: "Bearer token.sig",
      cookie: "better-auth.session_token=abc",
      range: "bytes=0-10",
      "if-none-match": '"etag"',
      "sec-fetch-site": "same-origin",
    };
    await handler(new Request("https://kaipu.app/api/v1/assets", { headers: kept }));
    for (const [name, value] of Object.entries(kept)) {
      expect(sent().headers.get(name)).toBe(value);
    }
  });

  it("drops every address and proxy header the client chose", async () => {
    const { handler, sent } = proxyWith(undefined, { proxySecret: SECRET });
    await handler(
      new Request("https://kaipu.app/api/auth/sign-in/email", {
        method: "POST",
        headers: {
          "x-forwarded-for": "1.2.3.4",
          "x-forwarded-host": "evil.example",
          "x-forwarded-proto": "http",
          "x-real-ip": "1.2.3.4",
          [CLIENT_ADDRESS_HEADER]: "1.2.3.4",
          [PROXY_SECRET_HEADER]: "guess",
        },
      }),
    );
    for (const name of [
      "x-forwarded-for",
      "x-forwarded-host",
      "x-forwarded-proto",
      "x-real-ip",
      "cf-connecting-ip",
      CLIENT_ADDRESS_HEADER,
      PROXY_SECRET_HEADER,
    ]) {
      expect(sent().headers.get(name), name).toBeNull();
    }
  });

  it("names the visitor's address, and proves it, with the shared secret", async () => {
    const { handler, sent } = proxyWith(undefined, { proxySecret: SECRET });
    await handler(
      new Request("https://kaipu.app/api/auth/get-session", {
        headers: { "cf-connecting-ip": "203.0.113.9", [CLIENT_ADDRESS_HEADER]: "1.2.3.4" },
      }),
    );
    expect(sent().headers.get(CLIENT_ADDRESS_HEADER)).toBe("203.0.113.9");
    expect(sent().headers.get(PROXY_SECRET_HEADER)).toBe(SECRET);
    expect(sent().headers.get("cf-connecting-ip")).toBeNull();
  });

  it.each([
    ["no secret", undefined, { "cf-connecting-ip": "203.0.113.9" }],
    ["an empty secret", "", { "cf-connecting-ip": "203.0.113.9" }],
    ["no visitor address", SECRET, {}],
  ])("names no address with %s", async (_, proxySecret, headers) => {
    const { handler, sent } = proxyWith(undefined, { proxySecret });
    await handler(new Request("https://kaipu.app/api/auth/get-session", { headers }));
    expect(sent().headers.get(CLIENT_ADDRESS_HEADER)).toBeNull();
    expect(sent().headers.get(PROXY_SECRET_HEADER)).toBeNull();
  });
});

describe("a backend address with a trailing slash", () => {
  it.each(["https://backend.convex.site/", "https://backend.convex.site//"])(
    "gives %s no double slash in the path",
    async (backendUrl) => {
      const { handler, sent } = proxyWith(undefined, { backendUrl });
      await handler(new Request("https://kaipu.app/api/auth/get-session?x=1"));
      expect(sent().url).toBe("https://backend.convex.site/api/auth/get-session?x=1");
    },
  );
});

describe("on a Worker Version URL, which holds production's secrets", () => {
  const PREVIEW = "https://1a2b3c4d-kaipu-web.example.workers.dev";

  it.each(["GET", "HEAD"])("passes %s and names no address", async (method) => {
    const { handler, sent } = proxyWith(undefined, { proxySecret: SECRET });
    const response = await handler(
      new Request(`${PREVIEW}/api/auth/get-session`, {
        method,
        headers: {
          "cf-connecting-ip": "203.0.113.9",
          [CLIENT_ADDRESS_HEADER]: "1.2.3.4",
          [PROXY_SECRET_HEADER]: "guess",
        },
      }),
    );
    expect(response.status).toBe(200);
    expect(sent().headers.get(CLIENT_ADDRESS_HEADER)).toBeNull();
    expect(sent().headers.get(PROXY_SECRET_HEADER)).toBeNull();
  });

  it.each(["POST", "PUT", "PATCH", "DELETE", "OPTIONS"])(
    "refuses %s without asking the backend",
    async (method) => {
      const { handler, fetchFn } = proxyWith(undefined, { proxySecret: SECRET });
      const response = await handler(new Request(`${PREVIEW}/api/v1/assets/1`, { method }));
      expect(response.status).toBe(403);
      expect(fetchFn).not.toHaveBeenCalled();
    },
  );

  it("is recognised with a trailing dot in the host name", async () => {
    const { handler, fetchFn } = proxyWith();
    const response = await handler(
      new Request("https://v-kaipu-web.example.workers.dev./api/auth/sign-out", { method: "POST" }),
    );
    expect(response.status).toBe(403);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it.each([
    "http://localhost:3001",
    "http://127.0.0.1:8787",
    "https://kaipu.app",
    "https://workers.dev.example.com",
  ])("leaves writes from %s alone", async (origin) => {
    const { handler, sent } = proxyWith(undefined, { proxySecret: SECRET });
    await handler(
      new Request(`${origin}/api/auth/sign-out`, {
        method: "POST",
        headers: { "cf-connecting-ip": "203.0.113.9" },
      }),
    );
    expect(sent().method).toBe("POST");
    expect(sent().headers.get(PROXY_SECRET_HEADER)).toBe(SECRET);
  });
});

describe("what comes back", () => {
  const signedIn = () => {
    const headers = new Headers({
      "set-auth-token": "token.sig",
      "access-control-expose-headers": "set-auth-token, x-keep",
    });
    headers.append("set-cookie", "__Secure-a=1; Domain=backend.convex.site; Path=/; HttpOnly");
    headers.append("set-cookie", "b=2; Path=/; Expires=Thu, 01 Jan 2099 00:00:00 GMT");
    return new Response("{}", { headers });
  };

  it("keeps each cookie separate, without its Domain", async () => {
    const { handler } = proxyWith(signedIn);
    const response = await handler(new Request("https://kaipu.app/api/auth/sign-in/email"));
    expect(response.headers.getSetCookie()).toEqual([
      "__Secure-a=1; Path=/; HttpOnly",
      "b=2; Path=/; Expires=Thu, 01 Jan 2099 00:00:00 GMT",
    ]);
  });

  it("never gives the caller the bearer token header, whatever its Origin", async () => {
    const { handler } = proxyWith(signedIn);
    const response = await handler(
      new Request("https://kaipu.app/api/auth/sign-in/email", {
        headers: { origin: "kaipu-record://app" },
      }),
    );
    expect(response.headers.get("set-auth-token")).toBeNull();
    expect(response.headers.get("access-control-expose-headers")).toBe("x-keep");
  });

  it("hands a redirect to the caller with its cookies", async () => {
    const { handler } = proxyWith(() => {
      const headers = new Headers({ location: "https://kaipu.app/videos" });
      headers.append("set-cookie", "a=1; Path=/");
      return new Response(null, { status: 302, headers });
    });
    const response = await handler(new Request("https://kaipu.app/api/auth/callback/google"));
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("https://kaipu.app/videos");
    expect(response.headers.getSetCookie()).toEqual(["a=1; Path=/"]);
  });

  it.each([204, 304])("answers %i with no body, keeping the ETag", async (status) => {
    const { handler } = proxyWith(() => withEmptyStreamBody(status, { etag: '"v1"' }));
    const response = await handler(new Request("https://kaipu.app/app-assets/a.js"));
    expect(response.status).toBe(status);
    expect(response.body).toBeNull();
    expect(response.headers.get("etag")).toBe('"v1"');
  });

  it("asks for a HEAD request with GET and drops the body", async () => {
    const { handler, sent } = proxyWith(
      () => new Response("<html>", { headers: { "content-type": "text/html" } }),
    );
    const response = await handler(new Request("https://kaipu.app/auth/login", { method: "HEAD" }));
    expect(sent().method).toBe("GET");
    expect(response.status).toBe(200);
    expect(response.body).toBeNull();
    expect(response.headers.get("content-type")).toBe("text/html");
  });

  it("forbids framing HTML, and only HTML", async () => {
    const html = proxyWith(
      () => new Response("<html>", { headers: { "content-type": "text/html; charset=utf-8" } }),
    );
    expect(
      (await html.handler(new Request("https://kaipu.app/videos"))).headers.get("x-frame-options"),
    ).toBe("DENY");

    const script = proxyWith(
      () => new Response("x", { headers: { "content-type": "text/javascript" } }),
    );
    expect(
      (await script.handler(new Request("https://kaipu.app/app-assets/a.js"))).headers.get(
        "x-frame-options",
      ),
    ).toBeNull();
  });

  it("answers 502 with no detail when the backend is unreachable, logging one line", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { handler } = proxyWith(
      () => {
        throw new Error("Network connection lost.");
      },
      { proxySecret: SECRET, logPrefix: "cloud-proxy" },
    );
    const response = await handler(
      new Request("https://kaipu.app/api/auth/sign-in/email", {
        method: "POST",
        body: "password=hunter2",
        headers: { cookie: "session=abc", "cf-connecting-ip": "203.0.113.9" },
      }),
    );
    expect(response.status).toBe(502);
    expect(await response.text()).toBe("Bad Gateway");
    expect(error.mock.calls).toEqual([["[cloud-proxy] unreachable: Network connection lost."]]);
  });
});

describe("with a real backend and fetch", () => {
  let server: Server | undefined;

  afterEach(async () => {
    await new Promise((resolve) => server?.close(resolve));
    server = undefined;
  });

  async function listen(answer: Parameters<typeof createServer>[1]) {
    server = createServer(answer);
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }

  it("relays a compressed answer decoded, without its old encoding and length", async () => {
    const packed = gzipSync("hello ".repeat(100));
    const backendUrl = await listen((_req, res) => {
      res.writeHead(200, {
        "content-type": "text/plain",
        "content-encoding": "gzip",
        "content-length": String(packed.length),
      });
      res.end(packed);
    });
    const response = await createProxyHandler({ backendUrl })(
      new Request("https://kaipu.app/app-assets/a.txt"),
    );
    expect(response.headers.get("content-encoding")).toBeNull();
    expect(response.headers.get("content-length")).toBeNull();
    expect(await response.text()).toBe("hello ".repeat(100));
  });

  it("does not follow the backend's redirect", async () => {
    const backendUrl = await listen((_req, res) => {
      res.writeHead(302, { location: "/elsewhere" });
      res.end();
    });
    const response = await createProxyHandler({ backendUrl })(
      new Request("https://kaipu.app/api/auth/callback/google"),
    );
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("/elsewhere");
  });
});
