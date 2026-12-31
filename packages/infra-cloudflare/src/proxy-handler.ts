import { CLIENT_ADDRESS_HEADER, PROXY_SECRET_HEADER } from "@kaipu/domain/constants";

export interface ProxyOptions {
  backendUrl: string;
  /** Shared with the backend, so that it believes our word about the visitor's address. */
  proxySecret?: string;
  fetchFn?: (request: Request) => Promise<Response>;
  logPrefix?: string;
}

// Never passed on as the client sent them: features/authentication-hardening.md.
const CALLER_HEADERS = [
  "x-forwarded-for",
  "x-forwarded-host",
  "x-forwarded-proto",
  "x-real-ip",
  "cf-connecting-ip",
  CLIENT_ADDRESS_HEADER,
  PROXY_SECRET_HEADER,
  "host",
];

const NULL_BODY_STATUSES = new Set([101, 103, 204, 205, 304]);

// A Worker Version URL runs with production's secrets: features/authentication-hardening.md.
const isVersionUrl = (url: URL) => url.hostname.replace(/\.$/, "").endsWith(".workers.dev");

const isRead = (method: string) => method === "GET" || method === "HEAD";

function outgoing(request: Request, backendUrl: string, proxySecret?: string): Request {
  const url = new URL(request.url);
  const copy = new Request(`${backendUrl}${url.pathname}${url.search}`, request);
  const sent = new Request(copy, {
    // The backend's static hosting answers GET only.
    method: request.method === "HEAD" ? "GET" : request.method,
    // A redirect belongs to the caller, with its cookies (Google's callback).
    redirect: "manual",
  });

  for (const name of CALLER_HEADERS) sent.headers.delete(name);
  const address = request.headers.get("cf-connecting-ip");
  if (proxySecret && address) {
    sent.headers.set(CLIENT_ADDRESS_HEADER, address);
    sent.headers.set(PROXY_SECRET_HEADER, proxySecret);
  }
  return sent;
}

function incomingHeaders(response: Response): Headers {
  const headers = new Headers(response.headers);
  headers.delete("content-encoding");
  headers.delete("content-length");

  // Stripped for every caller: features/authentication-hardening.md.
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

export function createProxyHandler(options: ProxyOptions): (request: Request) => Promise<Response> {
  const { fetchFn = (request: Request) => fetch(request), logPrefix = "proxy" } = options;

  const backendUrl = options.backendUrl.replace(/\/+$/, "");

  return async (request: Request): Promise<Response> => {
    const preview = isVersionUrl(new URL(request.url));
    if (preview && !isRead(request.method)) return new Response("Forbidden", { status: 403 });

    let response: Response;
    try {
      response = await fetchFn(
        outgoing(request, backendUrl, preview ? undefined : options.proxySecret),
      );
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
