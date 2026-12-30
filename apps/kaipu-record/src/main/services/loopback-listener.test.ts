import { createServer, request } from "node:http";
import { connect, type AddressInfo, type Socket } from "node:net";
import { networkInterfaces } from "node:os";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MAX_CONNECTIONS,
  startLoopbackListener,
  type LoopbackListener,
  type LoopbackListenerOptions,
} from "./loopback-listener";

const PAGES = {
  done: { lang: "en", title: "You are signed in", body: "Return to Kaipu." },
  failed: { lang: "es", title: "No terminó <ya>", body: "Vuelve a Kaipu." },
};

const open: LoopbackListener[] = [];

afterEach(() => {
  for (const listener of open.splice(0)) listener.close();
  vi.restoreAllMocks();
});

async function start(overrides: Partial<LoopbackListenerOptions> = {}) {
  const onCode = vi.fn(async (_code: string) => true);
  const listener = (await startLoopbackListener({
    accepts: (code, state) => code === "CODE" && state === "STATE",
    onCode,
    pages: () => PAGES,
    ...overrides,
  }))!;
  open.push(listener);
  return { listener, onCode, port: listener.port };
}

interface Reply {
  status: number;
  headers: Record<string, unknown>;
  body: string;
}

function send(
  port: number,
  options: {
    path?: string;
    host?: string;
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    address?: string;
  } = {},
): Promise<Reply | "refused"> {
  return new Promise((resolve) => {
    const req = request(
      {
        host: options.address ?? "127.0.0.1",
        port,
        path: options.path ?? "/callback?code=CODE&state=STATE",
        method: options.method ?? "GET",
        headers: { host: options.host ?? `127.0.0.1:${port}`, ...options.headers },
        agent: false,
        timeout: 1000,
      },
      (res) => {
        let body = "";
        res.on("data", (chunk) => (body += chunk));
        res.on("end", () => resolve({ status: res.statusCode!, headers: res.headers, body }));
      },
    );
    req.on("timeout", () => req.destroy());
    req.on("error", () => resolve("refused"));
    req.end(options.body);
  });
}

const statusOf = (reply: Reply | "refused") => (reply === "refused" ? reply : reply.status);

/** A raw connection: what it received once the listener closed it. */
function raw(port: number, bytes: string): { socket: Socket; closed: Promise<string> } {
  const socket = connect(port, "127.0.0.1", () => socket.write(bytes));
  let received = "";
  socket.on("data", (chunk) => (received += chunk));
  socket.on("error", () => {});
  return { socket, closed: new Promise((resolve) => socket.on("close", () => resolve(received))) };
}

describe("startLoopbackListener", () => {
  it("answers the attempt's callback with a static page and stops listening", async () => {
    const { port, onCode } = await start();

    const reply = (await send(port)) as Reply;

    expect(onCode).toHaveBeenCalledExactlyOnceWith("CODE");
    expect(reply.status).toBe(200);
    expect(reply.headers["cache-control"]).toBe("no-store");
    expect(reply.headers["referrer-policy"]).toBe("no-referrer");
    expect(reply.headers["content-security-policy"]).toBe(
      "default-src 'none'; style-src 'unsafe-inline'",
    );
    expect(reply.headers.connection).toBe("close");
    expect(reply.headers["access-control-allow-origin"]).toBeUndefined();
    expect(reply.body).toContain("You are signed in");
    expect(reply.body).toContain("Return to Kaipu.");
    expect(reply.body).not.toMatch(/CODE|STATE/);
    expect(await send(port)).toBe("refused");
  });

  it("says so when the sign-in did not work, with the page's words escaped", async () => {
    const { port } = await start({ onCode: async () => Promise.reject(new Error("x")) });
    const reply = (await send(port)) as Reply;
    expect(reply.body).toContain('<html lang="es">');
    expect(reply.body).toContain("No terminó &lt;ya&gt;");
  });

  it.each([
    ["the wrong path", { path: "/?code=CODE&state=STATE" }, 404],
    ["a path under the right one", { path: "/callback/x?code=CODE&state=STATE" }, 404],
    ["another host name (DNS rebinding)", { host: "evil.example" }, 400],
    ["localhost instead of the address", { host: "localhost" }, 400],
    ["a POST", { method: "POST" }, 400],
    ["a body", { headers: { "content-length": "4" }, body: "data" }, 400],
    ["no code", { path: "/callback?state=STATE" }, 400],
    ["two codes", { path: "/callback?code=CODE&code=CODE&state=STATE" }, 400],
    ["a wrong state", { path: "/callback?code=CODE&state=OTHER" }, 400],
  ])("refuses %s and keeps waiting for the real callback", async (_name, options, status) => {
    const { port, onCode } = await start();

    expect(statusOf(await send(port, options))).toBe(status);
    expect(onCode).not.toHaveBeenCalled();

    expect(statusOf(await send(port))).toBe(200);
    expect(onCode).toHaveBeenCalledOnce();
  });

  it("refuses headers over 8 KB and keeps waiting", async () => {
    const { port, onCode } = await start();

    const { closed } = raw(
      port,
      `GET /callback?code=CODE&state=STATE HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nX-Big: ${"a".repeat(9000)}\r\n\r\n`,
    );

    expect(await closed).not.toContain(" 200 ");
    expect(onCode).not.toHaveBeenCalled();
    expect(statusOf(await send(port))).toBe(200);
  });

  it("drops a client that does not finish its request, and keeps waiting", async () => {
    const { port, onCode } = await start({ readTimeoutMs: 100 });
    const startedAt = Date.now();

    const { closed } = raw(port, "GET /callback?code=CODE&state=STATE HTTP/1.1\r\n");

    expect(await closed).toBe("");
    expect(Date.now() - startedAt).toBeLessThan(1500);
    expect(onCode).not.toHaveBeenCalled();
    expect(statusOf(await send(port))).toBe(200);
  });

  it("hangs up once it has refused, so a body that never comes holds nothing", async () => {
    const { port } = await start({ readTimeoutMs: 60_000 });

    const { closed } = raw(
      port,
      `POST /callback HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nContent-Length: 100\r\n\r\n`,
    );

    expect(await closed).toContain(" 400 ");
  });

  it("takes no more than a few connections at once", async () => {
    const { port, listener } = await start({ readTimeoutMs: 60_000 });
    const held = Array.from({ length: MAX_CONNECTIONS }, () => raw(port, ""));
    await Promise.all(held.map(({ socket }) => new Promise((done) => socket.on("connect", done))));

    expect(await raw(port, "").closed).toBe("");

    listener.close();
    await Promise.all(held.map(({ closed }) => closed));
  });

  it("stops listening when the attempt times out", async () => {
    const { port } = await start({ timeoutMs: 50 });
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(await send(port)).toBe("refused");
  });

  it("close (cancel, a new attempt, quit) drops open connections and stops listening", async () => {
    const { listener, port } = await start();
    const idle = raw(port, "");
    await new Promise((resolve) => idle.socket.on("connect", resolve));

    listener.close();
    listener.close();

    await idle.closed;
    expect(await send(port)).toBe("refused");
  });

  it("closing while the sign-in is finishing still answers the browser", async () => {
    let finish!: (ok: boolean) => void;
    const onCode = vi.fn(() => new Promise<boolean>((resolve) => (finish = resolve)));
    const { listener, port } = await start({ onCode });

    const reply = send(port);
    await vi.waitFor(() => expect(onCode).toHaveBeenCalled());
    listener.close();
    finish(true);

    expect(statusOf(await reply)).toBe(200);
  });

  it("gives up without throwing when the port cannot be opened", async () => {
    const taken = createServer();
    await new Promise<void>((resolve) => taken.listen(0, "127.0.0.1", resolve));
    try {
      const listener = await startLoopbackListener({
        accepts: () => true,
        onCode: async () => true,
        pages: () => PAGES,
        port: (taken.address() as AddressInfo).port,
      });
      expect(listener).toBeNull();
    } finally {
      await new Promise((resolve) => taken.close(resolve));
    }
  });

  it("listens on 127.0.0.1 only", async () => {
    const { port } = await start();
    const others = Object.values(networkInterfaces())
      .flat()
      .filter((net) => net && !net.internal && net.family === "IPv4")
      .map((net) => net!.address);

    for (const address of ["::1", ...others]) {
      expect(await send(port, { address })).toBe("refused");
    }
    expect(statusOf(await send(port))).toBe(200);
  });

  it("never logs", async () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((method) =>
      vi.spyOn(console, method),
    );
    const { port } = await start();
    await send(port, { path: "/callback?code=CODE&state=OTHER" });
    await send(port);
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  });
});
