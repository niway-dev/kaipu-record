// Rationale and contracts: features/server-profiles.md
import {
  SERVER_DISCOVERY_PATH,
  SERVER_PROTOCOL_VERSION,
  serverDiscoverySchema,
  type ServerDiscovery,
} from "@kaipu/domain/schemas";
import { isAllowedWebOrigin, normalizeServerAddress } from "./address";

export const DISCOVERY_TIMEOUT_MS = 5_000;
export const DISCOVERY_MAX_BYTES = 64 * 1024;
const MAX_REDIRECTS = 3;

export type DiscoveryResult =
  | { ok: true; discovery: ServerDiscovery }
  | { ok: false; reason: "no-connection" | "not-kaipu" | "newer-protocol" }
  | { ok: false; reason: "redirected"; redirectOrigin: string };

export interface DiscoveryOptions {
  timeoutMs?: number;
  maxBytes?: number;
}

/**
 * Read `GET /.well-known/kaipu.json` from an origin. No cookies and no bearer go with it, the
 * whole exchange has one time limit, the body has a size limit, and a redirect that leaves the
 * origin is refused instead of followed.
 */
export async function fetchServerDiscovery(
  origin: string,
  { timeoutMs = DISCOVERY_TIMEOUT_MS, maxBytes = DISCOVERY_MAX_BYTES }: DiscoveryOptions = {},
): Promise<DiscoveryResult> {
  const signal = AbortSignal.timeout(timeoutMs);
  let url = new URL(SERVER_DISCOVERY_PATH, origin);
  try {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      const response = await fetch(url, {
        redirect: "manual",
        credentials: "omit",
        headers: { accept: "application/json" },
        signal,
      });
      const location = response.headers.get("location");
      if (response.status >= 300 && response.status < 400 && location) {
        await response.body?.cancel();
        // Not a web address (unreadable, `javascript:`, `file:`): nothing to name or follow.
        const next = URL.canParse(location, url) ? new URL(location, url) : null;
        if (next?.protocol !== "https:" && next?.protocol !== "http:") {
          return { ok: false, reason: "not-kaipu" };
        }
        if (next.origin !== origin) {
          return { ok: false, reason: "redirected", redirectOrigin: next.origin };
        }
        url = next;
        continue;
      }
      if (!response.ok) {
        await response.body?.cancel();
        return { ok: false, reason: response.status >= 500 ? "no-connection" : "not-kaipu" };
      }
      const body = await readCapped(response, maxBytes);
      if (body === null) return { ok: false, reason: "not-kaipu" };
      const result = parseDiscovery(body);
      return result.ok && !isAllowedWebOrigin(origin, result.discovery.webUrl)
        ? { ok: false, reason: "not-kaipu" }
        : result;
    }
    return { ok: false, reason: "not-kaipu" };
  } catch {
    return { ok: false, reason: "no-connection" };
  }
}

/** The body as text, or null once it passes the limit. */
async function readCapped(response: Response, maxBytes: number): Promise<string | null> {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(chunks).toString("utf-8");
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
}

/** A discovery document from its text, checked. */
export function parseDiscovery(text: string): DiscoveryResult {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { ok: false, reason: "not-kaipu" };
  }
  // Before the schema: a newer protocol may have changed the rest of the document.
  const head = (json ?? {}) as { product?: unknown; protocolVersion?: unknown };
  if (
    head.product === "kaipu" &&
    typeof head.protocolVersion === "number" &&
    head.protocolVersion > SERVER_PROTOCOL_VERSION
  ) {
    return { ok: false, reason: "newer-protocol" };
  }
  const parsed = serverDiscoverySchema.safeParse(json);
  if (!parsed.success) return { ok: false, reason: "not-kaipu" };
  // The web address is opened in a browser: it follows the same rules as a server address.
  const web = normalizeServerAddress(parsed.data.webUrl);
  if (!web.ok) return { ok: false, reason: "not-kaipu" };
  return { ok: true, discovery: { ...parsed.data, webUrl: web.origin } };
}
