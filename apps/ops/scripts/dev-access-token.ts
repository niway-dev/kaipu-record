// DEV ONLY. Prints a locally signed stand-in for a Cloudflare Access JWT and the ACCESS_JWKS_JSON
// line that makes the local Worker accept it, so the panel can be opened with `wrangler dev`.
// The Worker's guard is unchanged: it still verifies signature, issuer, audience and expiry. Never
// put the printed ACCESS_JWKS_JSON anywhere but a local env file; it replaces Access's real signing keys.
//
//   bun scripts/dev-access-token.ts owner@example.com
//
// Reads ACCESS_TEAM_DOMAIN and ACCESS_AUD from the local env file (bun loads it). The private key
// is kept in `.env.dev-access-key` (ignored by git through `.env.*`) so the token and the JWKS line
// stay valid between runs.
import { exportJWK, generateKeyPair, importJWK, SignJWT } from "jose";
import type { JWK } from "jose";
import { normalizeTeamDomain } from "../src/access";

const KEY_FILE = new URL("../.env.dev-access-key", import.meta.url);
const KID = "dev";

export type DevKey = { privateJwk: JWK; publicJwk: JWK };

export async function newDevKey(): Promise<DevKey> {
  const { privateKey, publicKey } = await generateKeyPair("RS256", { extractable: true });
  const common = { kid: KID, alg: "RS256", use: "sig" };
  return {
    privateJwk: { ...(await exportJWK(privateKey)), ...common },
    publicJwk: { ...(await exportJWK(publicKey)), ...common },
  };
}

export const jwksFor = (key: DevKey) => ({ keys: [key.publicJwk] });

export async function signDevToken(
  key: DevKey,
  o: { email: string; ACCESS_TEAM_DOMAIN: string; ACCESS_AUD: string; hours?: number },
): Promise<string> {
  const issuer = normalizeTeamDomain(o.ACCESS_TEAM_DOMAIN);
  if (!issuer)
    throw new Error("ACCESS_TEAM_DOMAIN is not set to a usable https URL (see .env.example).");
  const audience = o.ACCESS_AUD.trim();
  if (!audience || audience.includes("PLACEHOLDER"))
    throw new Error("ACCESS_AUD is not set (any local value works, e.g. dev-aud).");
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({ email: o.email })
    .setProtectedHeader({ alg: "RS256", kid: KID })
    .setIssuer(issuer)
    .setAudience(audience)
    .setIssuedAt(now)
    .setExpirationTime(now + (o.hours ?? 8) * 3600)
    .sign(await importJWK(key.privateJwk, "RS256"));
}

async function loadOrCreateKey(): Promise<DevKey> {
  const file = Bun.file(KEY_FILE);
  if (await file.exists()) return (await file.json()) as DevKey;
  const key = await newDevKey();
  await Bun.write(KEY_FILE, JSON.stringify(key));
  return key;
}

if (import.meta.main) {
  const email = process.argv[2];
  if (!email?.includes("@")) {
    console.error("usage: bun scripts/dev-access-token.ts <operator email>");
    process.exit(1);
  }
  try {
    const key = await loadOrCreateKey();
    const token = await signDevToken(key, {
      email,
      ACCESS_TEAM_DOMAIN: process.env.ACCESS_TEAM_DOMAIN ?? "",
      ACCESS_AUD: process.env.ACCESS_AUD ?? "",
    });
    console.log(
      "# 1. Put this line in apps/ops/.env (local only, never in production), then restart `bun run dev`:",
    );
    console.log(`ACCESS_JWKS_JSON='${JSON.stringify(jwksFor(key))}'`);
    console.log("\n# 2. Send this as the Cf-Access-Jwt-Assertion header (valid 8 hours):");
    console.log(token);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
