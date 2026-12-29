import { policies } from "niway-admin-kit";
import type { AccessConfig } from "niway-admin-kit";
import { features } from "niway-admin-kit/features";
import { betterAuth } from "better-auth";
import { isOperatorEmail, verifyAccessJwt } from "./access";
import type { AccessEnv } from "./access";
import { cfAccess } from "./cf-access-plugin";
import { featureRegistry } from "./feature-registry";

export type AuthEnv = AccessEnv & {
  DB: D1Database;
  BETTER_AUTH_SECRET: string;
  BETTER_AUTH_URL: string;
  OPERATOR_EMAILS: string;
};

/** Operator sessions last 8 hours. */
const SESSION_SECONDS = 8 * 60 * 60;

/** False when the session signer is missing or too short to start Better Auth safely. */
export function isAuthConfigured(env: Pick<AuthEnv, "BETTER_AUTH_SECRET">): boolean {
  return (env.BETTER_AUTH_SECRET?.trim().length ?? 0) >= 32;
}

/** Both policies must pass: the session user is an operator, and the request's Access JWT is theirs. */
export function featuresAccess(env: AuthEnv): AccessConfig {
  return {
    mode: "all",
    policies: [
      policies.custom("operator", ({ user }) => isOperatorEmail(env, user.email)),
      policies.custom("cf-access-jwt", async ({ user, request }) => {
        const claims = await verifyAccessJwt(env, request);
        return !!claims && claims.email.trim().toLowerCase() === user.email.trim().toLowerCase();
      }),
    ],
  };
}

export function makeAuth(env: AuthEnv) {
  // Better Auth falls back to a public default secret when this is empty and NODE_ENV is not
  // production (Workers do not set it), so refuse to start instead.
  if (!isAuthConfigured(env)) {
    throw new Error("BETTER_AUTH_SECRET is missing or shorter than 32 characters");
  }
  return betterAuth({
    database: env.DB,
    secret: env.BETTER_AUTH_SECRET,
    baseURL: env.BETTER_AUTH_URL,
    // The only sign-in is the cf-access plugin: no password, no social providers, no sign-up.
    emailAndPassword: { enabled: false },
    session: { expiresIn: SESSION_SECONDS },
    rateLimit: { enabled: true, storage: "database" },
    advanced: {
      // Better Auth trusts x-forwarded-for by default; Cloudflare overwrites cf-connecting-ip only.
      ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] },
    },
    plugins: [cfAccess(env), features({ registry: featureRegistry, access: featuresAccess(env) })],
  });
}
