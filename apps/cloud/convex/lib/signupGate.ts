/**
 * Who may create an account. Checked in `databaseHooks.user.create.before`, so email and Google
 * go through it, and once more ahead of `/sign-up/email`.
 */
import { APIError, createAuthMiddleware } from "better-auth/api";

import type { Env } from "./env";

export const SIGNUP_NOT_ALLOWED = "SIGNUP_NOT_ALLOWED";

export const normalizeEmail = (email: string): string => email.trim().toLowerCase();

export type AccessRuleKind = "invited" | "blocked";
export type RuleLookup = (email: string) => Promise<AccessRuleKind | null>;

/**
 * A lookup that throws cannot tell us who is invited or blocked, so the gate refuses rather
 * than letting the sign-up through.
 */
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
 * A `hooks.before` middleware. Better Auth looks the address up before the database hook runs and
 * answers `USER_ALREADY_EXISTS` for a registered one, which tells it apart from an unregistered
 * one. An unlisted address is refused before that lookup.
 *
 * Open mode does nothing here: refusing an address there would make a blocked one stand out.
 * A password that fails Better Auth's own length rules is left to the handler as well, so a short
 * password cannot tell an invited address (400) from an unknown one (422).
 */
export const refuseUnlistedSignUp = (signup: Env["signup"], lookup: RuleLookup) =>
  createAuthMiddleware(async (ctx) => {
    if (ctx.path !== "/sign-up/email") return;
    if (signup.mode === "open") return;
    const email: unknown = ctx.body?.email;
    if (typeof email !== "string") return;
    const password: unknown = ctx.body?.password;
    const { minPasswordLength, maxPasswordLength } = ctx.context.password.config;
    if (
      typeof password !== "string" ||
      password.length < minPasswordLength ||
      password.length > maxPasswordLength
    ) {
      return;
    }
    await assertSignupAllowed(email, signup, lookup);
  });
