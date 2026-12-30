/**
 * Who may create an account. A `databaseHooks.user.create.before` hook, so email and Google go
 * through the same check.
 */
import { APIError } from "better-auth/api";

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
