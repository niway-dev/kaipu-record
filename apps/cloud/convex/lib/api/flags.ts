/** Ops switches. Public; a session adds the caller's own grants. */
import { flagsContract } from "@kaipu/api-contract";
import { implement } from "@orpc/server";

import { createAuth } from "../../auth";
import { withoutUnsignedBearer } from "../bearer";
import { readOpsFlags } from "../opsFlags";
import type { ApiContext } from "./context";

const impl = implement(flagsContract).$context<ApiContext>();

/** The signed-in user, or undefined. An invalid or expired session reads as signed out. */
async function currentUserId({ ctx, headers }: ApiContext): Promise<string | undefined> {
  if (!headers.has("authorization") && !headers.has("cookie")) return undefined;
  const session = await createAuth(ctx).api.getSession({
    headers: withoutUnsignedBearer(headers),
    // As in authMiddleware: a revoked session stops counting at once.
    query: { disableCookieCache: true },
  });
  return session?.user.id;
}

export const flagsRouter = impl.router({
  read: impl.read.handler(async ({ context }) => ({
    data: await readOpsFlags(context.ctx, () => currentUserId(context)),
    error: null,
  })),
});
