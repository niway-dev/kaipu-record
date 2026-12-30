/**
 * Account linking rules for "Continue with Google".
 *
 * An implicit Google sign-in on an existing user with the same, Google-verified email links to
 * that user even when the local email+password account is UNVERIFIED, and in that case drops
 * the password and every earlier session: whoever registered the address first (possibly someone
 * who never owned the inbox) must not keep a way back in. This module is that guard.
 *
 * Better Auth facts it relies on (oauth2/link-account.mjs, db/with-hooks.mjs):
 * - the implicit link runs the account create hooks before `emailVerified` is updated and before
 *   the new session exists;
 * - a plain Error thrown from `create.before` aborts the write and answers
 *   `error=unable_to_link_account`, so the sign-in fails closed. An `APIError` would escape the
 *   OAuth callback instead.
 *
 * Each adapter call commits on its own (they are separate mutations), so the destructive work
 * happens in `before`: if anything fails, the Google row is never written.
 */
import type { BetterAuthOptions } from "better-auth";
import { getOAuthState } from "better-auth/api";

import { logEvent } from "./events";

export class LinkRefusedError extends Error {
  constructor() {
    super("unable to link account");
    this.name = "LinkRefusedError";
  }
}

export type LinkFlow = "implicit" | "manual-link";

export interface LinkDecisionInput {
  /** Provider of the account row being created. */
  providerId: string;
  flow: LinkFlow;
  user: { email: string; emailVerified: boolean };
  /** The user's accounts BEFORE the new row. */
  existingAccounts: ReadonlyArray<{ id: string; providerId: string }>;
  /** Claims read from Google's id_token; `null` when there is no id_token to read. */
  google: { email: string | null; emailVerified: boolean } | null;
}

export type LinkDecision =
  | { kind: "none" }
  | { kind: "refuse"; reason: "google-email-not-verified" | "google-email-mismatch" }
  /** Delete every account row attached while the email was unverified, and every session. */
  | { kind: "drop-unverified-credential"; accountIds: string[] }
  /** A signed-in user linked a Google account with the same, verified email. */
  | { kind: "mark-email-verified" };

const sameEmail = (a: string | null, b: string): boolean =>
  a !== null && a.trim().toLowerCase() === b.trim().toLowerCase();

/** Pure: every linking side effect is decided here, so it is testable without OAuth. */
export function decideLinkSideEffects(input: LinkDecisionInput): LinkDecision {
  if (input.providerId !== "google") return { kind: "none" };

  if (input.flow === "manual-link") {
    // They keep the password: they proved it (signed in) and the inbox (Google).
    if (
      !input.user.emailVerified &&
      input.google?.emailVerified === true &&
      sameEmail(input.google.email, input.user.email)
    ) {
      return { kind: "mark-email-verified" };
    }
    return { kind: "none" };
  }

  // No earlier accounts means this is the Google sign-up itself, allowed even when Google has
  // not verified the email.
  if (input.existingAccounts.length === 0) return { kind: "none" };

  // Joining an existing user requires Google's proof of the inbox. Better Auth already refuses
  // this (Google is not a trusted provider), so reaching here means a config change: fail closed.
  if (input.google?.emailVerified !== true) {
    return { kind: "refuse", reason: "google-email-not-verified" };
  }
  if (!sameEmail(input.google.email, input.user.email)) {
    return { kind: "refuse", reason: "google-email-mismatch" };
  }

  // A verified account keeps its password and sessions.
  if (input.user.emailVerified) return { kind: "none" };

  // Everything attached so far was attached by whoever registered the address without owning
  // the inbox: the password, and any Google account linked from that session.
  return {
    kind: "drop-unverified-credential",
    accountIds: input.existingAccounts.map((account) => account.id),
  };
}

/**
 * Reads `email` and `email_verified` from a Google id_token WITHOUT checking its signature.
 * Safe here because Better Auth just received the token from Google's token endpoint over TLS
 * in this same request (the id-token sign-in path is disabled). Malformed reads as no claims.
 */
export function readGoogleIdTokenClaims(
  idToken: string | null | undefined,
): { email: string | null; emailVerified: boolean } | null {
  if (!idToken) return null;
  const payload = idToken.split(".")[1];
  if (!payload) return null;
  try {
    const base64 = payload.replace(/-/g, "+").replace(/_/g, "/");
    const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
    const claims = JSON.parse(atob(padded)) as { email?: unknown; email_verified?: unknown };
    return {
      email: typeof claims.email === "string" ? claims.email : null,
      emailVerified: claims.email_verified === true || claims.email_verified === "true",
    };
  } catch {
    return null;
  }
}

interface AccountRow {
  id?: string;
  userId: string;
  providerId: string;
  idToken?: string | null;
}

type HookContext = Parameters<
  NonNullable<
    NonNullable<
      NonNullable<NonNullable<BetterAuthOptions["databaseHooks"]>["account"]>["create"]
    >["before"]
  >
>[1];

async function detectFlow(ctx: NonNullable<HookContext>, account: AccountRow): Promise<LinkFlow> {
  if (ctx.path === "/link-social") return "manual-link";
  if (ctx.path === "/callback/:id") {
    // No state (or a state for another user) is treated as implicit: the safe default, because
    // the implicit rules only ever remove access, never grant it.
    const state = await getOAuthState().catch(() => null);
    if (state?.link && String(state.link.userId) === String(account.userId)) return "manual-link";
  }
  return "implicit";
}

async function decide(
  ctx: NonNullable<HookContext>,
  account: AccountRow,
): Promise<{ decision: LinkDecision; userId: string }> {
  const adapter = ctx.context.internalAdapter;
  const user = await adapter.findUserById(account.userId);
  if (!user) throw new LinkRefusedError();
  const accounts = await adapter.findAccounts(account.userId);
  const decision = decideLinkSideEffects({
    providerId: account.providerId,
    flow: await detectFlow(ctx, account),
    user: { email: user.email, emailVerified: user.emailVerified },
    existingAccounts: accounts.filter((existing) => existing.id !== account.id),
    google: readGoogleIdTokenClaims(account.idToken),
  });
  return { decision, userId: user.id };
}

export interface AccountLinkingDeps {
  /** Records the one-time "we removed your password" notice. */
  recordCredentialDropped: (userId: string) => Promise<void>;
}

/** `databaseHooks.account` for the Better Auth instance. */
export function accountLinkingHooks(deps: AccountLinkingDeps) {
  return {
    create: {
      before: async (account: AccountRow, ctx: HookContext) => {
        if (account.providerId !== "google") return;
        // Every Google account is created inside an auth endpoint; without one we cannot check.
        if (!ctx) throw new LinkRefusedError();

        const { decision, userId } = await decide(ctx, account);
        if (decision.kind === "refuse") {
          logEvent({ name: "auth.link.refused", userId, reason: decision.reason });
          throw new LinkRefusedError();
        }
        if (decision.kind !== "drop-unverified-credential") return;

        const adapter = ctx.context.internalAdapter;
        // Order matters: a retry only repeats this cleanup while an earlier account row is
        // still there. So sessions go first; a failure after that can never leave the other
        // person's session alive on the claimed account.
        await adapter.deleteUserSessions(userId);
        // Half-finished ways back in that name this user: a `link-social` OAuth state, a
        // desktop sign-in code, a password-reset token. Each is a verification row whose value
        // holds the id.
        await ctx.context.adapter.deleteMany({
          model: "verification",
          where: [{ field: "value", operator: "contains", value: userId }],
        });
        for (const id of decision.accountIds) await adapter.deleteAccount(id);
        // Again: a session opened with the old password while the rows were being removed.
        await adapter.deleteUserSessions(userId);
        await deps.recordCredentialDropped(userId);
        logEvent({ name: "auth.link.unverified_credential_dropped", userId });
      },
      after: async (account: AccountRow, ctx: HookContext) => {
        if (account.providerId !== "google" || !ctx) return;
        try {
          const { decision, userId } = await decide(ctx, account);
          if (decision.kind !== "mark-email-verified") return;
          await ctx.context.internalAdapter.updateUser(userId, { emailVerified: true });
          logEvent({ name: "auth.link.email_verified_by_google", userId });
        } catch (err) {
          // The link itself succeeded; the user just stays unverified. Never throw here: the
          // row already exists and a throw would only turn a working link into a 500.
          console.error("could not mark the email verified after a Google link", {
            userId: account.userId,
            error: err instanceof Error ? err.name : "unknown",
          });
        }
      },
    },
  };
}

/** `account` options. */
export const accountOptions = {
  accountLinking: {
    enabled: true,
    // Only reachable through linkSocial (a signed-in user); implicit linking always matches by
    // email. Google stays out of trustedProviders: its email_verified claim is required.
    allowDifferentEmails: true,
    // An implicit Google sign-in may join an UNVERIFIED email+password user. The create hook
    // above makes that safe.
    requireLocalEmailVerified: false,
  },
  // Kaipu never calls Google APIs; encrypt the stored access/refresh tokens at rest anyway.
  encryptOAuthTokens: true,
} satisfies BetterAuthOptions["account"];
