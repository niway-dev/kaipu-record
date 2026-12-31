/** Account deletion: status, request and restore. */
import { accountContract } from "@kaipu/api-contract";
import { ACCOUNT_DELETION_FRESH_SESSION_MS } from "@kaipu/domain/constants";
import type { AccountDeletionStatus } from "@kaipu/domain/schemas";
import { implement, ORPCError } from "@orpc/server";

import { internal } from "../../_generated/api";
import type { ActionCtx } from "../../_generated/server";
import { emailLocale, sendAccountEmail } from "../email";
import { sessionMiddleware, type ApiContext } from "./context";

const impl = implement(accountContract).$context<ApiContext>();

type Pending = { requestedAt: number; scheduledAt: number };

const statusOf = (deletion: Pending | null): AccountDeletionStatus =>
  deletion
    ? {
        status: "scheduled",
        requestedAt: new Date(deletion.requestedAt).toISOString(),
        scheduledAt: new Date(deletion.scheduledAt).toISOString(),
      }
    : { status: "active" };

/** The declared types matter: this module is part of `internal`, so inference would be circular. */
const find = (ctx: ActionCtx, userId: string): Promise<Pending | null> =>
  ctx.runQuery(internal.accountDeletion.find, { userId });

const schedule = (
  ctx: ActionCtx,
  userId: string,
  locale: "en" | "es",
): Promise<Pending & { created: boolean }> =>
  ctx.runMutation(internal.accountDeletion.schedule, { userId, locale });

export const accountRouter = impl.router({
  deletionStatus: impl.deletionStatus.use(sessionMiddleware).handler(async ({ context }) => ({
    data: statusOf(await find(context.ctx, context.userId)),
    error: null,
  })),

  requestDeletion: impl.requestDeletion.use(sessionMiddleware).handler(async ({ context }) => {
    const { ctx, env, userId, email, signedInAt, headers, auth } = context;
    // Written so that an unreadable date refuses.
    if (!(Date.now() - signedInAt <= ACCOUNT_DELETION_FRESH_SESSION_MS)) {
      throw new ORPCError("FORBIDDEN", {
        message: "Sign in again to delete your account",
        data: { kind: "session-not-fresh" },
      });
    }
    const locale = emailLocale(new Request(env.siteUrl, { headers }));
    // Scheduled first: whatever fails after this, the account is already deactivated.
    const deletion = await schedule(ctx, userId, locale);
    // Mailed before the sessions go: a retry finds the schedule in place and sends nothing.
    if (deletion.created) {
      await sendAccountEmail(env, { id: userId, email }, locale, {
        template: "account-deletion-scheduled",
        scheduledAt: deletion.scheduledAt,
        signInUrl: `${env.siteUrl}/auth/login?redirect=%2Faccount`,
      });
    }
    // Web cookies and desktop tokens alike, this one included.
    await (await auth.$context).internalAdapter.deleteUserSessions(userId);
    return { data: statusOf(deletion), error: null };
  }),

  restore: impl.restore.use(sessionMiddleware).handler(async ({ context }) => {
    await context.ctx.runMutation(internal.accountDeletion.cancel, { userId: context.userId });
    return { data: { status: "active" as const }, error: null };
  }),
});
