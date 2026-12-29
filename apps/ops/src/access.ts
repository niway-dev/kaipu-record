import { createLocalJWKSet, createRemoteJWKSet, jwtVerify } from "jose";
import type { JWTPayload } from "jose";

export type AccessEnv = {
  ACCESS_TEAM_DOMAIN: string;
  ACCESS_AUD: string;
  /** Where the Worker is served. `ACCESS_JWKS_JSON` is honoured only when this is a loopback http origin. */
  BETTER_AUTH_URL?: string;
  /** Local and test use only: a JWKS document that replaces the team's remote key set. */
  ACCESS_JWKS_JSON?: string;
};

export type AccessClaims = JWTPayload & { email: string };

export const ACCESS_JWT_HEADER = "cf-access-jwt-assertion";

type KeySet = ReturnType<typeof createRemoteJWKSet>;

// Key sets are cached per URL (remote) or per document (injected) for the life of the isolate.
const remoteKeySets = new Map<string, KeySet>();
const localKeySets = new Map<string, KeySet>();

/** Unset or still the placeholder from wrangler.jsonc: nothing can be verified against it. */
function configured(value: string | undefined): value is string {
  const v = value?.trim();
  return !!v && !v.includes("REPLACE_ME");
}

/** `https://<team>.cloudflareaccess.com` with no trailing slash, or null when unusable. */
export function normalizeTeamDomain(raw: string | undefined): string | null {
  if (!configured(raw)) return null;
  const trimmed = raw.trim().replace(/\/+$/, "");
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const url = new URL(withScheme);
    if (url.protocol !== "https:" || url.pathname !== "/" || url.search || url.hash) return null;
    return url.origin;
  } catch {
    return null;
  }
}

/** True when both Access settings are usable; false means every sign-in is refused as unconfigured. */
export function isAccessConfigured(env: AccessEnv): boolean {
  return normalizeTeamDomain(env.ACCESS_TEAM_DOMAIN) !== null && configured(env.ACCESS_AUD);
}

/** `http://localhost` or `http://127.0.0.1`, any port, nothing else. */
export function isLoopbackHttpOrigin(raw: string | undefined): boolean {
  try {
    const url = new URL(raw ?? "");
    return (
      url.protocol === "http:" && (url.hostname === "localhost" || url.hostname === "127.0.0.1")
    );
  } catch {
    return false;
  }
}

let warnedInjectedIgnored = false;

function keySetFor(env: AccessEnv, issuer: string): KeySet | null {
  let injected = env.ACCESS_JWKS_JSON?.trim();
  if (injected && !isLoopbackHttpOrigin(env.BETTER_AUTH_URL)) {
    // Never log the value: it is a key set, and its presence here is the problem.
    if (!warnedInjectedIgnored) {
      warnedInjectedIgnored = true;
      console.warn(
        "ops: ACCESS_JWKS_JSON is set but BETTER_AUTH_URL is not a loopback http origin; ignoring it",
      );
    }
    injected = undefined;
  }
  if (injected) {
    let keySet = localKeySets.get(injected);
    if (!keySet) {
      try {
        keySet = createLocalJWKSet(JSON.parse(injected)) as unknown as KeySet;
      } catch {
        return null;
      }
      localKeySets.set(injected, keySet);
    }
    return keySet;
  }
  const url = `${issuer}/cdn-cgi/access/certs`;
  let keySet = remoteKeySets.get(url);
  if (!keySet) {
    keySet = createRemoteJWKSet(new URL(url));
    remoteKeySets.set(url, keySet);
  }
  return keySet;
}

/**
 * Verifies the Cloudflare Access JWT on a request: RS256 signature against the team's keys, the
 * team issuer, this app's audience, an expiry, and a string `email` claim. Anything else, and any
 * missing setting, answers null (never "skip the check").
 */
export async function verifyAccessJwt(
  env: AccessEnv,
  request: Request | null | undefined,
): Promise<AccessClaims | null> {
  const token = request?.headers.get(ACCESS_JWT_HEADER);
  if (!token) return null;
  const issuer = normalizeTeamDomain(env.ACCESS_TEAM_DOMAIN);
  const audience = configured(env.ACCESS_AUD) ? env.ACCESS_AUD.trim() : null;
  if (!issuer || !audience) return null;
  const keySet = keySetFor(env, issuer);
  if (!keySet) return null;
  try {
    const { payload } = await jwtVerify(token, keySet, {
      issuer,
      audience,
      algorithms: ["RS256"],
      // A token with no `exp` would never expire.
      requiredClaims: ["exp"],
    });
    if (typeof payload.email !== "string" || payload.email.length === 0) return null;
    return payload as AccessClaims;
  } catch {
    return null;
  }
}

/** Operator emails: comma list, trimmed and lowercased. An empty list means nobody. */
export function parseOperatorEmails(raw: string | undefined): string[] {
  return (raw ?? "")
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
}

export function isOperatorEmail(
  env: { OPERATOR_EMAILS?: string },
  email: string | undefined | null,
): boolean {
  return !!email && parseOperatorEmails(env.OPERATOR_EMAILS).includes(email.trim().toLowerCase());
}
