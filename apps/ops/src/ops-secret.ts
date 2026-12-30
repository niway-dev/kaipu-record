/** `OPS_API_SECRET`: what ops and the Kaipu API prove themselves to each other with. */

const MIN_SECRET_LENGTH = 32;

let warnedShort = false;

/** The secret, or null when the link to the API is off. A short one counts as unset. */
export function opsApiSecret(env: { OPS_API_SECRET?: string }): string | null {
  const secret = env.OPS_API_SECRET?.trim();
  if (!secret) return null;
  if (secret.length >= MIN_SECRET_LENGTH) return secret;
  if (!warnedShort) {
    warnedShort = true;
    console.error("ops: OPS_API_SECRET is shorter than 32 characters, so it counts as unset");
  }
  return null;
}

/** Constant time: both sides are hashed, so their lengths do not show either. */
export async function bearerMatches(authorization: string | null, secret: string) {
  const digest = async (text: string) =>
    new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  const [given, expected] = await Promise.all([
    digest(authorization ?? ""),
    digest(`Bearer ${secret}`),
  ]);
  return expected.reduce((difference, byte, i) => difference | (byte ^ given[i]!), 0) === 0;
}
