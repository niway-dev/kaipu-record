import { createExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { importJWK, SignJWT } from "jose";
import app from "../src/worker";
import type { Env } from "../src/worker";

type TestEnv = Env & { TEST_ACCESS_PRIVATE_JWK: string; TEST_ATTACKER_PRIVATE_JWK: string };
export const testEnv = env as unknown as TestEnv;

export const ORIGIN = "http://localhost:8787";
export const OPERATOR = "operator@example.com";
export const SECOND_OPERATOR = "second@example.com";
export const STRANGER = "stranger@example.com";

type JwtOptions = {
  aud?: string;
  iss?: string;
  /** Sign with the attacker's key instead of the Access team's key. */
  forged?: boolean;
  /** Seconds from now; negative means already expired. */
  expiresIn?: number;
  /** Leave `exp` out entirely. */
  noExp?: boolean;
};

/** A signed Access JWT. `email: null` leaves the claim out (like a service token). */
export async function accessJwt(email: string | null, o: JwtOptions = {}): Promise<string> {
  const jwk = JSON.parse(
    o.forged ? testEnv.TEST_ATTACKER_PRIVATE_JWK : testEnv.TEST_ACCESS_PRIVATE_JWK,
  );
  const key = await importJWK(jwk, "RS256");
  const now = Math.floor(Date.now() / 1000);
  const jwt = new SignJWT(email === null ? {} : { email })
    .setProtectedHeader({ alg: "RS256", kid: "test" })
    .setIssuer(o.iss ?? testEnv.ACCESS_TEAM_DOMAIN)
    .setAudience(o.aud ?? testEnv.ACCESS_AUD)
    .setIssuedAt(now - 3600);
  if (!o.noExp) jwt.setExpirationTime(now + (o.expiresIn ?? 3600));
  return jwt.sign(key);
}

type CallOptions = Omit<RequestInit, "body"> & {
  body?: unknown;
  jwt?: string;
  cookie?: string;
  ip?: string;
  headers?: Record<string, string>;
  env?: Partial<Env>;
};

/** Calls the Worker in-process, the same way the runtime would. */
export async function call(path: string, o: CallOptions = {}): Promise<Response> {
  const { body, jwt, cookie, ip, headers = {}, env: envOverride, ...init } = o;
  const h = new Headers(headers);
  if (jwt) h.set("cf-access-jwt-assertion", jwt);
  if (cookie) h.set("cookie", cookie);
  if (ip) h.set("cf-connecting-ip", ip);
  let payload: BodyInit | undefined;
  if (body !== undefined) {
    payload = typeof body === "string" ? body : JSON.stringify(body);
    if (!h.has("content-type")) h.set("content-type", "application/json");
  }
  const request = new Request(`${ORIGIN}${path}`, { ...init, headers: h, body: payload });
  const ctx = createExecutionContext();
  return app.fetch(request, Object.assign({}, testEnv, envOverride) as Env, ctx);
}

/** "name=value" pairs of every Set-Cookie of a response, ready for a Cookie header. */
export function cookiesOf(res: Response): string {
  return res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
}

export async function resetDb() {
  for (const table of [
    "featureGrant",
    "featureState",
    "rateLimit",
    "session",
    "account",
    "verification",
    "user",
  ]) {
    await testEnv.DB.prepare(`delete from "${table}"`).run();
  }
}

export const SECURITY_HEADERS = {
  "content-security-policy": "frame-ancestors 'none'",
  "x-frame-options": "DENY",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
} as const;

export function expectSecurityHeaders(res: Response) {
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
    if (res.headers.get(name) !== value)
      throw new Error(`missing ${name}: ${res.headers.get(name)}`);
  }
}
