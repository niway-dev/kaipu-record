/** What every `/api/v1` handler gets, and the sign-in check the private routes share. */
import type { EnforcedLimits } from "@kaipu/domain/schemas";
import { ORPCError, os } from "@orpc/server";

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

export const authMiddleware = os.$context<ApiContext>().middleware(async ({ context, next }) => {
  const auth = createAuth(context.ctx);
  // Bearer or cookie, through Better Auth, never from the cookie cache: a revoked session stops
  // working on the next call. An unsigned bearer is dropped first: see lib/bearer.ts.
  const headers = withoutUnsignedBearer(context.headers);
  const session = await auth.api.getSession({ headers, query: { disableCookieCache: true } });
  if (!session?.user) throw new ORPCError("UNAUTHORIZED");
  return next({ context: { auth, userId: session.user.id, sessionHeaders: headers } });
});
