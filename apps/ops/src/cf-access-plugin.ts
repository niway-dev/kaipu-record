import { APIError, createAuthEndpoint } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import type { BetterAuthPlugin } from "better-auth";
import { isAccessConfigured, isOperatorEmail, verifyAccessJwt } from "./access";
import type { AccessEnv } from "./access";

export type CfAccessEnv = AccessEnv & { OPERATOR_EMAILS: string };

/**
 * The only way to get a Better Auth session in this app: `POST /api/auth/cf-access/session`
 * accepts a valid Cloudflare Access JWT whose email is an operator, creates the user on first
 * use (already verified: Access verified it) and sets the session cookie. No password or social
 * sign-in is enabled, so nothing else can create a session.
 */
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
        // The email is the caller's own verified claim; the panel shows it so the person knows which account Access signed in.
        if (!isOperatorEmail(env, email)) {
          throw new APIError("FORBIDDEN", { message: "Not an operator", email });
        }

        const found = await c.context.internalAdapter.findUserByEmail(email);
        const user =
          found?.user ??
          // The second argument only feeds `user.validateUserInfo`, which this app does not use.
          (await c.context.internalAdapter.createUser({ email, name: email, emailVerified: true }, {
            method: "other",
          } as never));
        const session = await c.context.internalAdapter.createSession(user.id);
        await setSessionCookie(c, { session, user });
        return c.json({ ok: true, email });
      }),
    },
  };
}
