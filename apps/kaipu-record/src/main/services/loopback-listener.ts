/**
 * The one-off server on this computer that a browser sign-in returns to (RFC 8252, section 7.3).
 * The server's web page sends the single-use code to `http://127.0.0.1:<port>/callback`.
 *
 * Anything on this computer, and any web page, can send requests here. So a request that is not
 * the attempt's own callback gets 404 or 400 and the listener keeps waiting: one stray request
 * must not end a sign-in.
 *
 * Nothing here logs: the request line carries the code and the state.
 *
 * No Electron import, so every rule is tested with plain HTTP requests.
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo, Socket } from "node:net";

export const LOOPBACK_HOST = "127.0.0.1";
export const LOOPBACK_CALLBACK_PATH = "/callback";
export const ATTEMPT_TIMEOUT_MS = 10 * 60 * 1000;
const READ_TIMEOUT_MS = 2000;
const MAX_HEADER_BYTES = 8 * 1024;
/** A browser opens a few connections at most; more than this is someone else. */
export const MAX_CONNECTIONS = 32;

/** The words of an answer page. Fixed app copy, never anything from the request. */
export interface LoopbackPage {
  lang: string;
  title: string;
  body: string;
}

export interface LoopbackListenerOptions {
  /** True when `code` and `state` belong to the attempt this listener serves. */
  accepts(code: string, state: string): boolean;
  /** Finish the sign-in. True when it worked; the answer page follows it. */
  onCode(code: string): Promise<boolean>;
  pages(): { done: LoopbackPage; failed: LoopbackPage };
  timeoutMs?: number;
  readTimeoutMs?: number;
  /** Tests only: the operating system picks the port. */
  port?: number;
}

export interface LoopbackListener {
  port: number;
  /** Stop listening. An accepted callback still gets its answer. Safe to call twice. */
  close(): void;
}

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function renderPage(page: LoopbackPage): string {
  return `<!doctype html>
<html lang="${escapeHtml(page.lang)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(page.title)}</title>
<style>
body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 24px;
  font-family: system-ui, sans-serif; text-align: center; background: #141015; color: #f7f2f5; }
h1 { font-size: 22px; margin: 0 0 8px; }
p { margin: 0; color: #b9aeb6; }
</style>
</head>
<body>
<main>
<h1>${escapeHtml(page.title)}</h1>
<p>${escapeHtml(page.body)}</p>
</main>
</body>
</html>
`;
}

const SECURITY_HEADERS = {
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
  "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'",
  "X-Content-Type-Options": "nosniff",
  Connection: "close",
} as const;

function refuse(res: ServerResponse, status: 400 | 404): void {
  res.writeHead(status, { ...SECURITY_HEADERS, "Content-Length": "0" });
  // Once answered, hang up: a client that announced a body and never sends it must not stay.
  res.end(() => res.req.socket.destroy());
}

function answer(res: ServerResponse, page: LoopbackPage): void {
  if (res.destroyed) return;
  const html = renderPage(page);
  res.writeHead(200, {
    ...SECURITY_HEADERS,
    "Content-Type": "text/html; charset=utf-8",
    "Content-Length": String(Buffer.byteLength(html)),
  });
  res.end(html);
}

/** The single `code` and `state` of a `/callback` query, or null. */
function callbackParams(query: string): { code: string; state: string } | null {
  const params = new URLSearchParams(query);
  const codes = params.getAll("code");
  const states = params.getAll("state");
  if (codes.length !== 1 || states.length !== 1 || !codes[0] || !states[0]) return null;
  return { code: codes[0], state: states[0] };
}

/**
 * Listen on a port the operating system picks. Null when no port can be opened: the sign-in then
 * goes on without one, and the web page shows a code to paste.
 */
export function startLoopbackListener(
  options: LoopbackListenerOptions,
): Promise<LoopbackListener | null> {
  const readTimeoutMs = options.readTimeoutMs ?? READ_TIMEOUT_MS;
  const sockets = new Set<Socket>();
  /** A connection that has not sent a whole request in time is dropped. */
  const readTimers = new Map<Socket, ReturnType<typeof setTimeout>>();
  let port = 0;
  let closed = false;
  /** The connection whose callback was accepted; it is owed an answer. */
  let claimed: Socket | null = null;
  let attemptTimer: ReturnType<typeof setTimeout> | undefined;

  function stopReadTimer(socket: Socket): void {
    clearTimeout(readTimers.get(socket));
    readTimers.delete(socket);
  }

  function close(): void {
    if (closed) return;
    closed = true;
    clearTimeout(attemptTimer);
    server.close();
    for (const socket of sockets) if (socket !== claimed) socket.destroy();
  }

  function handle(req: IncomingMessage, res: ServerResponse): void {
    stopReadTimer(req.socket);
    // DNS rebinding: a page on another name that resolves here still sends its own name.
    if (req.headers.host !== `${LOOPBACK_HOST}:${port}`) return refuse(res, 400);
    const [path, ...query] = (req.url ?? "").split("?");
    if (path !== LOOPBACK_CALLBACK_PATH) return refuse(res, 404);
    const hasBody =
      req.headers["transfer-encoding"] !== undefined ||
      Number(req.headers["content-length"] ?? 0) !== 0;
    if (req.method !== "GET" || hasBody) return refuse(res, 400);
    const params = callbackParams(query.join("?"));
    if (closed || claimed || !params || !options.accepts(params.code, params.state))
      return refuse(res, 400);

    claimed = req.socket;
    // The attempt is over either way: the exchange consumes the verifier even when it fails.
    close();
    void options
      .onCode(params.code)
      .catch(() => false)
      .then((ok) => {
        const pages = options.pages();
        answer(res, ok ? pages.done : pages.failed);
      });
  }

  const server = createServer({ maxHeaderSize: MAX_HEADER_BYTES }, handle);
  server.maxConnections = MAX_CONNECTIONS;
  server.on("connection", (socket) => {
    sockets.add(socket);
    readTimers.set(
      socket,
      setTimeout(() => socket.destroy(), readTimeoutMs),
    );
    socket.on("close", () => {
      stopReadTimer(socket);
      sockets.delete(socket);
    });
  });

  return new Promise((resolve) => {
    const onListenError = (): void => resolve(null);
    server.once("error", onListenError);
    server.listen({ host: LOOPBACK_HOST, port: options.port ?? 0 }, () => {
      server.removeListener("error", onListenError);
      // A later server error must not crash the app; the attempt just stops answering.
      server.on("error", () => close());
      port = (server.address() as AddressInfo).port;
      attemptTimer = setTimeout(close, options.timeoutMs ?? ATTEMPT_TIMEOUT_MS);
      attemptTimer.unref();
      resolve({ port, close });
    });
  });
}
