// Rationale and contracts: features/server-profiles.md

export type AddressCheck =
  | { ok: true; origin: string }
  | { ok: false; reason: "invalid-address" | "insecure-address" };

const MAX_LENGTH = 2048;
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1"]);
// Anything outside printable ASCII: whitespace and control characters (the URL parser silently
// strips tabs and newlines) and non-ASCII (look-alike hosts).
const NOT_PRINTABLE_ASCII = /[^\x21-\x7e]/;
const INVALID: AddressCheck = { ok: false, reason: "invalid-address" };

/** An https server may not send the browser to plain http: the sign-in page gets the challenge. */
export function isAllowedWebOrigin(serverOrigin: string, webOrigin: string): boolean {
  return !serverOrigin.startsWith("https:") || webOrigin.startsWith("https:");
}

/**
 * The origin behind an address a person typed, or a server declared. `https://` is added when the
 * scheme is missing; `http` is only for this computer. A user name, a path, a query and a fragment
 * are refused rather than dropped, so what is saved is what was typed.
 */
export function normalizeServerAddress(input: unknown): AddressCheck {
  if (typeof input !== "string") return INVALID;
  const trimmed = input.trim();
  if (trimmed === "" || trimmed.length > MAX_LENGTH) return INVALID;
  if (NOT_PRINTABLE_ASCII.test(trimmed) || /[?#@\\]/.test(trimmed)) return INVALID;
  let url: URL;
  try {
    url = new URL(trimmed.includes("://") ? trimmed : `https://${trimmed}`);
  } catch {
    return INVALID;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return INVALID;
  if (url.pathname !== "/") return INVALID;
  const local = LOCAL_HOSTS.has(url.hostname);
  if (url.protocol === "http:" && !local) return { ok: false, reason: "insecure-address" };
  // A single word is a typo ("kaipu"), not a server on the internet.
  if (!local && (!url.hostname.includes(".") || url.hostname.endsWith("."))) return INVALID;
  return { ok: true, origin: url.origin };
}
