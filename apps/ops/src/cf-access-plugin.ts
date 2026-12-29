import { APIError, createAuthEndpoint, getSessionFromCtx } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import type { BetterAuthPlugin } from "better-auth";
import { isAccessConfigured, isOperatorEmail, verifyAccessJwt } from "./access";
import type { AccessEnv } from "./access";

export type CfAccessEnv = AccessEnv & { OPERATOR_EMAILS: string };

export async function findOrCreateUser<T extends { id: string }>(
  find: () => Promise<T | null>,
  create: () => Promise<T>,
): Promise<T> {
  const existing = await find();
  if (existing) return existing;
  try {
    return await create();
  } catch (error) {
    const again = await find();
    if (!again) throw error;
    return again;
  }
}

export function cfAccess(env: CfAccessEnv): BetterAuthPlugin {
  return {
    id: "cf-access",
    endpoints: {
      cfAccessSession: createAuthEndpoint("/cf-access/session", { method: "POST" }, async (c) => {
        if (!isAccessConfigured(env)) {
          throw new APIError("SERVICE_UNAVAILABLE", { message: "Access is not configured" });
        }
        const claims = await verifyAccessJwt(env, c.request);
        if (!claims) throw new APIError("UNAUTHORIZED", { message: "Access JWT required" });
        const email = claims.email.trim().toLowerCase();
        if (!isOperatorEmail(env, email)) {
          throw new APIError("FORBIDDEN", { message: "Not an operator", email });
        }

        const current = await getSessionFromCtx(c, {
          disableCookieCache: true,
          disableRefresh: true,
        }).catch(() => null);
        if (current?.user.email?.toLowerCase() === email) return c.json({ ok: true, email });

        const user = await findOrCreateUser(
          async () => (await c.context.internalAdapter.findUserByEmail(email))?.user ?? null,
          () =>
            c.context.internalAdapter.createUser(
              { email, name: email, emailVerified: true },
              { method: "other" },
            ),
        );
        const session = await c.context.internalAdapter.createSession(user.id);
        await setSessionCookie(c, { session, user });
        return c.json({ ok: true, email });
      }),
    },
  };
}
