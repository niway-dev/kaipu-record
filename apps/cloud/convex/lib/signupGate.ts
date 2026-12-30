/**
 * Who may create an account. Checked in `databaseHooks.user.create.before`, so email and Google
 * go through it, and once more ahead of `/sign-up/email`.
 */
import { APIError, createAuthMiddleware } from "better-auth/api";

import type { Env } from "./env";

export const SIGNUP_NOT_ALLOWED = "SIGNUP_NOT_ALLOWED";

export const normalizeEmail = (email: string): string => email.trim().toLowerCase();

export function isSignupAllowed(email: string, signup: Env["signup"]): boolean {
  if (signup.mode === "open") return true;
  const wanted = normalizeEmail(email);
  return signup.allowedEmails.some((allowed) => normalizeEmail(allowed) === wanted);
}

export function assertSignupAllowed(email: string, signup: Env["signup"]): void {
  if (isSignupAllowed(email, signup)) return;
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
 */
export const refuseUnlistedSignUp = (signup: Env["signup"]) =>
  createAuthMiddleware(async (ctx) => {
    if (ctx.path !== "/sign-up/email") return;
    const email: unknown = ctx.body?.email;
    if (typeof email === "string") assertSignupAllowed(email, signup);
  });
