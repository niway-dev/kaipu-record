import { APIError, createAuthMiddleware, formCsrfMiddleware } from "better-auth/api";
import { z } from "zod";

import type { Env } from "./env";

export const SIGNUP_NOT_ALLOWED = "SIGNUP_NOT_ALLOWED";
export const MAX_INVITES = 50;

export const normalizeEmail = (email: string): string => email.trim().toLowerCase();

// Mirrors Better Auth's `/sign-up/email` body schema so the hook knows whether the handler will
// reject the request before the gate decision.
const signUpEmailBody = z
  .object({
    name: z.string(),
    email: z.email(),
    password: z.string().nonempty(),
    image: z.string().optional(),
    callbackURL: z.string().optional(),
    rememberMe: z.boolean().optional(),
  })
  .and(z.record(z.string(), z.any()));

export type AccessRuleKind = "invited" | "blocked";
export type RuleLookup = (email: string) => Promise<AccessRuleKind | null>;

// A failed lookup cannot tell who is invited or blocked, so the gate refuses instead.
async function readRule(
  email: string,
  lookup: RuleLookup,
): Promise<AccessRuleKind | null | "unavailable"> {
  try {
    const rule = await lookup(normalizeEmail(email));
    return rule === "invited" || rule === "blocked" ? rule : rule === null ? null : "unavailable";
  } catch {
    return "unavailable";
  }
}

export async function isSignupAllowed(
  email: string,
  signup: Env["signup"],
  lookup: RuleLookup,
): Promise<boolean> {
  const rule = await readRule(email, lookup);
  if (rule === "unavailable" || rule === "blocked") return false;
  if (signup.mode === "open") return true;
  if (rule === "invited") return true;
  const wanted = normalizeEmail(email);
  return signup.allowedEmails.some((allowed) => normalizeEmail(allowed) === wanted);
}

export async function assertSignupAllowed(
  email: string,
  signup: Env["signup"],
  lookup: RuleLookup,
): Promise<void> {
  if (await isSignupAllowed(email, signup, lookup)) return;
  // 422, not 403: Better Auth turns a 403 on sign-up into a fake success.
  throw new APIError("UNPROCESSABLE_ENTITY", {
    code: SIGNUP_NOT_ALLOWED,
    message: "This server does not accept new accounts for this address.",
  });
}

/**
 * Runs before the handler, so it must leave every request the handler would reject before
 * `user.create.before` to the handler: otherwise a malformed sign-up tells an invited address
 * apart from an unknown one. It still refuses an unlisted registered address before the
 * duplicate lookup answers `USER_ALREADY_EXISTS`, which would enumerate accounts.
 */
export const refuseUnlistedSignUp = (signup: Env["signup"], lookup: RuleLookup) =>
  createAuthMiddleware(async (ctx) => {
    if (ctx.path !== "/sign-up/email") return;
    if (signup.mode === "open") return;
    if (
      !ctx.context.options.emailAndPassword?.enabled ||
      ctx.context.options.emailAndPassword?.disableSignUp
    ) {
      return;
    }
    const body = signUpEmailBody.safeParse(ctx.body);
    if (!body.success) return;
    const { minPasswordLength, maxPasswordLength } = ctx.context.password.config;
    if (
      body.data.password.length < minPasswordLength ||
      body.data.password.length > maxPasswordLength
    ) {
      return;
    }
    try {
      await formCsrfMiddleware(ctx);
    } catch {
      return;
    }
    await assertSignupAllowed(body.data.email, signup, lookup);
  });
