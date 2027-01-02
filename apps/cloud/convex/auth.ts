/**
 * Better Auth on Convex.
 *
 * `createAuth` also runs while `http.ts` loads, with an empty context and no variables set, only
 * to read the routes. So it never throws there: the variables are checked when a request arrives,
 * and a deployment with invalid ones answers every auth request with 503.
 */
import { electron } from "@better-auth/electron";
import { createClient, type AuthFunctions, type GenericCtx } from "@convex-dev/better-auth";
import { convex } from "@convex-dev/better-auth/plugins";
import { DESKTOP_AUTH_CLIENT_ID, DESKTOP_AUTH_ORIGIN } from "@kaipu/domain/constants";
import { APIError } from "better-auth/api";
import { betterAuth, type BetterAuthOptions } from "better-auth/minimal";
import { bearer } from "better-auth/plugins";

import { components, internal } from "./_generated/api";
import type { DataModel } from "./_generated/dataModel";
import authConfig from "./auth.config";
import { accountLinkingHooks, accountOptions } from "./lib/accountLinking";
import {
  authPath,
  limitFor,
  rateLimitKey,
  tooManyRequests,
  withVisitorAddress,
} from "./lib/authRateLimit";
import { withoutUnsignedBearer } from "./lib/bearer";
import { buildResetUrl, buildVerifyUrl, emailLocale, sendAuthEmail } from "./lib/email";
import { getEnv, type Env } from "./lib/env";
import { acceptInvitation } from "./lib/people";
import {
  assertSignupAllowed,
  normalizeEmail,
  refuseUnlistedSignUp,
  type RuleLookup,
} from "./lib/signupGate";
import { deleteUserData } from "./users";

const authFunctions: AuthFunctions = internal.auth;

const ACCOUNT_BLOCKED = "ACCOUNT_BLOCKED";

const accountBlocked = () =>
  new APIError("FORBIDDEN", {
    code: ACCOUNT_BLOCKED,
    message: "This account can't sign in to this server. Contact its owner.",
  });

export const authComponent = createClient<DataModel>(components.betterAuth, {
  authFunctions,
  triggers: {
    user: {
      onCreate: async (ctx, user) => {
        // Same transaction as the insert: an invitation is spent when its account is created.
        const email = normalizeEmail(user.email);
        const row = await ctx.db
          .query("accessRules")
          .withIndex("by_email", (q) => q.eq("email", email))
          .first();
        if (row?.kind === "invited") await ctx.db.delete(row._id);
        await acceptInvitation(ctx, { id: user._id, email });
      },
      onDelete: async (ctx, user) => {
        const email = normalizeEmail(user.email);
        const row = await ctx.db
          .query("accessRules")
          .withIndex("by_email", (q) => q.eq("email", email))
          .first();
        if (row) await ctx.db.delete(row._id);
        await deleteUserData(ctx, user._id, email);
      },
    },
    session: {
      onCreate: async (ctx, session) => {
        // Same transaction as the session insert: a block that landed after the before hook still
        // aborts this new session.
        const user = (await ctx.runQuery(components.betterAuth.adapter.findOne, {
          model: "user",
          where: [{ field: "_id", value: session.userId }],
        })) as { email?: unknown } | null;
        if (typeof user?.email !== "string" || user.email.trim() === "") throw accountBlocked();
        const rule = await ctx.runQuery(internal.accessRules.ruleFor, {
          email: user.email,
        });
        if (rule === "blocked") throw accountBlocked();
      },
    },
  },
});

export const { onCreate, onUpdate, onDelete } = authComponent.triggersApi();

/**
 * `kaipu:/` is the bare-scheme pattern for the Origin the desktop sends on `/electron/token`;
 * `kaipu-record://app` is the Origin of its email sign-in, without which Better Auth answers
 * `MISSING_OR_NULL_ORIGIN`.
 */
const DESKTOP_TRUSTED_ORIGINS = [DESKTOP_AUTH_ORIGIN, "kaipu-record://app"];

const canRunMutations = (
  ctx: GenericCtx<DataModel>,
): ctx is Extract<typeof ctx, { runMutation: unknown }> =>
  "runMutation" in ctx && typeof ctx.runMutation === "function";

const canRunQueries = (
  ctx: GenericCtx<DataModel>,
): ctx is Extract<typeof ctx, { runQuery: unknown }> =>
  "runQuery" in ctx && typeof ctx.runQuery === "function";

/** What the route table is read with when there are no variables yet. It serves no request. */
const PLACEHOLDER_ENV: Env = {
  authSecret: "placeholder-while-loading-routes",
  siteUrl: "http://localhost",
  serverName: "localhost",
  google: null,
  email: null,
  signup: { mode: "allowlist" },
  adminUserIds: [],
};

function authOptions(ctx: GenericCtx<DataModel>, env: Env) {
  const ruleLookup: RuleLookup = async (email) => {
    if (!canRunQueries(ctx)) throw new Error("cannot read access rules without a query context");
    return await ctx.runQuery(internal.accessRules.ruleFor, { email });
  };

  return {
    appName: "Kaipu Record",
    secret: env.authSecret,
    baseURL: env.siteUrl,
    trustedOrigins: [env.siteUrl, ...DESKTOP_TRUSTED_ORIGINS],
    database: authComponent.adapter(ctx),
    account: accountOptions,
    socialProviders: env.google
      ? { google: { ...env.google, prompt: "select_account", disableIdTokenSignIn: true } }
      : {},
    emailAndPassword: {
      enabled: true,
      resetPasswordTokenExpiresIn: 60 * 60,
      revokeSessionsOnPasswordReset: true,
      sendResetPassword: async ({ user, token }, request) => {
        await sendAuthEmail(env, user, emailLocale(request), {
          template: "reset-password",
          resetUrl: buildResetUrl(env.siteUrl, token),
        });
      },
    },
    emailVerification: {
      sendOnSignUp: true,
      autoSignInAfterVerification: false,
      expiresIn: 60 * 60 * 24,
      sendVerificationEmail: async ({ user, token }, request) => {
        await sendAuthEmail(env, user, emailLocale(request), {
          template: "verify-email",
          verifyUrl: buildVerifyUrl(env.siteUrl, token),
        });
      },
    },
    hooks: { before: refuseUnlistedSignUp(env.signup, ruleLookup) },
    databaseHooks: {
      user: {
        create: {
          before: async (user) => {
            await assertSignupAllowed(user.email, env.signup, ruleLookup);
          },
        },
      },
      session: {
        create: {
          before: async (session) => {
            let email: unknown;
            try {
              if (!canRunQueries(ctx)) throw new Error("no query context");
              const user = (await ctx.runQuery(components.betterAuth.adapter.findOne, {
                model: "user",
                where: [{ field: "_id", value: session.userId }],
              })) as { email?: unknown } | null;
              email = user?.email;
            } catch {
              throw accountBlocked();
            }
            if (typeof email !== "string" || email.trim() === "") throw accountBlocked();
            let rule;
            try {
              rule = await ruleLookup(email);
            } catch {
              throw accountBlocked();
            }
            if (rule === "blocked") throw accountBlocked();
          },
        },
      },
      account: accountLinkingHooks({
        recordCredentialDropped: async (userId) => {
          if (!canRunMutations(ctx)) throw new Error("cannot record the notice from a query");
          await ctx.runMutation(internal.users.recordNotice, {
            userId,
            kind: "credential-dropped",
          });
        },
      }),
    },
    // Counted in `rateLimits` instead: see lib/authRateLimit.ts.
    rateLimit: { enabled: false },
    advanced: {
      defaultCookieAttributes: {
        httpOnly: true,
        sameSite: "lax",
        secure: env.siteUrl.startsWith("https://"),
      },
    },
  } satisfies BetterAuthOptions;
}

function authPlugins() {
  return [
    // Also listed by the Convex plugin without `requireSignature`: see lib/bearer.ts.
    bearer({ requireSignature: true }),
    electron({ clientID: DESKTOP_AUTH_CLIENT_ID }),
    convex({ authConfig }),
  ];
}

export function createAuth(ctx: GenericCtx<DataModel>) {
  let env = PLACEHOLDER_ENV;
  let configError: Error | null = null;
  try {
    env = getEnv();
  } catch (err) {
    configError = err as Error;
  }

  const options = { ...authOptions(ctx, env), plugins: authPlugins() };
  const auth = betterAuth(options);

  const handler = async (incoming: Request): Promise<Response> => {
    if (configError) {
      // Variable names and reasons only; the response says nothing about them.
      console.error(configError.message);
      return Response.json(
        { code: "SERVER_NOT_CONFIGURED", message: "This server is not configured yet." },
        { status: 503 },
      );
    }
    const headers = await withVisitorAddress(withoutUnsignedBearer(incoming.headers));
    const request = headers === incoming.headers ? incoming : new Request(incoming, { headers });

    const path = authPath(request.url);
    const limit = limitFor(path);
    if (limit && canRunMutations(ctx)) {
      const verdict = await ctx.runMutation(internal.rateLimits.consume, {
        key: await rateLimitKey(request.headers, path),
        windowMs: limit.windowMs,
        max: limit.max,
      });
      if (!verdict.ok) return tooManyRequests(verdict.retryAfterMs);
    }
    return auth.handler(request);
  };

  return { ...auth, handler };
}
