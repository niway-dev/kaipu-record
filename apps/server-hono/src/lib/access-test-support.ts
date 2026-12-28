/**
 * Cloudflare Access application tokens signed with a key made for the test run. The public half
 * is served where the real adapter fetches it, so the tests verify these exactly as the Worker
 * verifies Cloudflare's. Placeholder values only, never the real team or audience.
 */
export const TEAM_DOMAIN = "https://team.cloudflareaccess.com";
export const AUD = "a".repeat(64);
export const OWNER_EMAIL = "owner@example.com";

const algorithm = {
  name: "RSASSA-PKCS1-v1_5",
  modulusLength: 2048,
  publicExponent: new Uint8Array([1, 0, 1]),
  hash: "SHA-256",
};
const newKeys = () =>
  crypto.subtle.generateKey(algorithm, true, ["sign", "verify"]) as Promise<CryptoKeyPair>;
let trusted: Promise<CryptoKeyPair> | undefined;
let untrusted: Promise<CryptoKeyPair> | undefined;
const trustedKeys = () => (trusted ??= newKeys());

export const accessJwks = async () => ({
  keys: [
    {
      ...((await crypto.subtle.exportKey("jwk", (await trustedKeys()).publicKey)) as JsonWebKey),
      kid: "k1",
      alg: "RS256",
      use: "sig",
    },
  ],
});

const base64Url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
const encode = (value: unknown) => base64Url(new TextEncoder().encode(JSON.stringify(value)));

export interface TokenOptions {
  email?: string | undefined;
  aud?: string;
  issuer?: string;
  /** Seconds from now; negative is already expired. */
  expiresIn?: number;
  /** Signed by a key the team does not publish. */
  forged?: boolean;
}

export const mintToken = async ({
  email = OWNER_EMAIL,
  aud = AUD,
  issuer = TEAM_DOMAIN,
  expiresIn = 3600,
  forged = false,
}: TokenOptions = {}) => {
  const now = Math.floor(Date.now() / 1000);
  const body = `${encode({ alg: "RS256", kid: "k1" })}.${encode({
    iss: issuer,
    aud: [aud],
    sub: "access-subject",
    email,
    type: "app",
    iat: now - 600,
    exp: now + expiresIn,
  })}`;
  const keys = forged ? await (untrusted ??= newKeys()) : await trustedKeys();
  const signature = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    keys.privateKey,
    new TextEncoder().encode(body),
  );
  return `${body}.${base64Url(new Uint8Array(signature))}`;
};
