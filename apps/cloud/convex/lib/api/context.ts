/** What every `/api/v1` handler gets, and the sign-in check the private routes share. */
import type { EnforcedLimits } from "@kaipu/domain/schemas";
import { ORPCError, os } from "@orpc/server";

import { internal } from "../../_generated/api";
import type { ActionCtx } from "../../_generated/server";
import { createAuth } from "../../auth";
import { withoutUnsignedBearer } from "../bearer";
import type { Env } from "../env";

export interface ApiContext {
  ctx: ActionCtx;
  env: Env;
  limits: EnforcedLimits;
  headers: Headers;
}

/**
 * A signed-in caller, an account scheduled for deletion included. Only the deletion routes use it:
 * every other private route uses `authMiddleware`.
 */
export const sessionMiddleware = os.$context<ApiContext>().middleware(async ({ context, next }) => {
  const auth = createAuth(context.ctx);
  // Bearer or cookie, through Better Auth, never from the cookie cache: a revoked session stops
  // working on the next call. An unsigned bearer is dropped first: see lib/bearer.ts.
  const headers = withoutUnsignedBearer(context.headers);
  const session = await auth.api.getSession({ headers, query: { disableCookieCache: true } });
  if (!session?.user) throw new ORPCError("UNAUTHORIZED");
  return next({
    context: {
      auth,
      userId: session.user.id,
      email: session.user.email,
      signedInAt: new Date(session.session.createdAt).getTime(),
      sessionHeaders: headers,
    },
  });
});

/** As `sessionMiddleware`, refusing an account that is scheduled for deletion. */
export const authMiddleware = sessionMiddleware.concat(async ({ context, next }) => {
  const deletion: { scheduledAt: number } | null = await context.ctx.runQuery(
    internal.accountDeletion.find,
    { userId: context.userId },
  );
  if (deletion) {
    throw new ORPCError("FORBIDDEN", {
      message: "This account is scheduled for deletion. Restore it to continue.",
      data: {
        kind: "account-deletion-scheduled",
        scheduledAt: new Date(deletion.scheduledAt).toISOString(),
      },
    });
  }
  return next();
});
