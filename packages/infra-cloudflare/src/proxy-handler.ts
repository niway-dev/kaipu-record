import { CLIENT_ADDRESS_HEADER, PROXY_SECRET_HEADER } from "@kaipu/domain/constants";

export interface ProxyOptions {
  /** The origin requests are passed to. */
  backendUrl: string;
  /** Shared with the backend, so that it believes our word about the visitor's address. */
  proxySecret?: string;
  fetchFn?: (request: Request) => Promise<Response>;
  logPrefix?: string;
}

/**
 * Headers that say who is calling, or through what. The client's own word for them is never
 * passed on: the backend's limits and session records are keyed on the address.
 */
const CALLER_HEADERS = [
  "x-forwarded-for",
  "x-forwarded-host",
  "x-forwarded-proto",
  "x-real-ip",
  "cf-connecting-ip",
  CLIENT_ADDRESS_HEADER,
  PROXY_SECRET_HEADER,
  // `fetch` writes it from the target.
  "host",
];

/** Statuses that carry no body. */
const NULL_BODY_STATUSES = new Set([101, 103, 204, 205, 304]);

function outgoing(request: Request, options: ProxyOptions): Request {
  const url = new URL(request.url);
  const copy = new Request(`${options.backendUrl}${url.pathname}${url.search}`, request);
  const sent = new Request(copy, {
    // The backend's static hosting answers GET only.
    method: request.method === "HEAD" ? "GET" : request.method,
    // A redirect belongs to the caller, with its cookies (Google's callback).
    redirect: "manual",
  });

  for (const name of CALLER_HEADERS) sent.headers.delete(name);
  const address = request.headers.get("cf-connecting-ip");
  if (options.proxySecret && address) {
    sent.headers.set(CLIENT_ADDRESS_HEADER, address);
    sent.headers.set(PROXY_SECRET_HEADER, options.proxySecret);
  }
  return sent;
}

function incomingHeaders(response: Response): Headers {
  const headers = new Headers(response.headers);
  // `fetch` has decoded the body, so these no longer describe it.
  headers.delete("content-encoding");
  headers.delete("content-length");

  // The bearer plugin sends the session token in `set-auth-token` after a sign-in. It is never
  // passed on: page JavaScript that read it would undo the session cookie's `httpOnly`. The
  // desktop app comes through here too and needs no exception, because it reads the same signed
  // token from the session cookie in `Set-Cookie`
  // (apps/kaipu-record/src/main/services/auth-client.ts).
  headers.delete("set-auth-token");
  const exposed = headers.get("access-control-expose-headers");
  if (exposed) {
    const kept = exposed
      .split(",")
      .map((name) => name.trim())
      .filter((name) => name.toLowerCase() !== "set-auth-token");
    if (kept.length > 0) headers.set("access-control-expose-headers", kept.join(", "));
    else headers.delete("access-control-expose-headers");
  }

  // Without `Domain`, a cookie binds to the address the caller used. One header per cookie: an
  // `Expires` date has a comma, so they cannot be joined.
  const cookies = response.headers.getSetCookie();
  if (cookies.length > 0) {
    headers.delete("set-cookie");
    for (const cookie of cookies) {
      headers.append("set-cookie", cookie.replace(/;\s*domain=[^;]*/gi, ""));
    }
  }

  if (headers.get("content-type")?.toLowerCase().includes("text/html")) {
    headers.set("x-frame-options", "DENY");
  }
  return headers;
}

/**
 * Passes a request on to the backend and its answer back, so that a browser and the desktop app
 * only ever see the website's own address and its cookies are first-party.
 */
export function createProxyHandler(options: ProxyOptions): (request: Request) => Promise<Response> {
  const { fetchFn = (request: Request) => fetch(request), logPrefix = "proxy" } = options;

  return async (request: Request): Promise<Response> => {
    let response: Response;
    try {
      response = await fetchFn(outgoing(request, options));
    } catch (error) {
      console.error(
        `[${logPrefix}] unreachable: ${error instanceof Error ? error.message : "unknown error"}`,
      );
      return new Response("Bad Gateway", { status: 502 });
    }

    const headers = incomingHeaders(response);
    const bodyless = request.method === "HEAD" || NULL_BODY_STATUSES.has(response.status);
    if (bodyless) void response.body?.cancel();
    return new Response(bodyless ? null : response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  };
}
