import { policies } from "niway-admin-kit";
import type { AccessConfig } from "niway-admin-kit";
import { betterAuthHost, toBetterAuthPlugin } from "niway-admin-kit/adapters/better-auth";
import { featuresDefinition } from "niway-admin-kit/features/definition";
import { betterAuth } from "better-auth";
import { isOperatorEmail, verifyAccessJwt } from "./access";
import type { AccessEnv } from "./access";
import { cfAccess } from "./cf-access-plugin";
import { featureRegistry } from "./feature-registry";
import { kaipuPeople, kaipuUsersClient } from "./kaipu-people";
import type { KaipuUsersEnv } from "./kaipu-people";

export type AuthEnv = AccessEnv &
  KaipuUsersEnv & {
    DB: D1Database;
    BETTER_AUTH_SECRET: string;
    BETTER_AUTH_URL: string;
    OPERATOR_EMAILS: string;
  };

const SESSION_SECONDS = 8 * 60 * 60;

export function isAuthConfigured(env: Pick<AuthEnv, "BETTER_AUTH_SECRET">): boolean {
  return (env.BETTER_AUTH_SECRET?.trim().length ?? 0) >= 32;
}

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
  // Secret required: see features/ops-panel.md.
  if (!isAuthConfigured(env)) {
    throw new Error("BETTER_AUTH_SECRET is missing or shorter than 32 characters");
  }
  return betterAuth({
    database: env.DB,
    secret: env.BETTER_AUTH_SECRET,
    baseURL: env.BETTER_AUTH_URL,
    emailAndPassword: { enabled: false },
    session: { expiresIn: SESSION_SECONDS },
    rateLimit: { enabled: true, storage: "database" },
    advanced: {
      // cf-connecting-ip only: see features/ops-panel.md.
      ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] },
    },
    plugins: [
      cfAccess(env),
      // `features()` looks people up among ops' own users; its definition takes the host that does it.
      toBetterAuthPlugin(
        featuresDefinition({
          registry: featureRegistry,
          host: kaipuPeople(kaipuUsersClient(env), betterAuthHost),
        }),
        { admin: featuresAccess(env) },
      ),
    ],
  });
}
