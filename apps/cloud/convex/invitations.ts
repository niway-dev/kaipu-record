/** The email an invited address gets. See features/ops-panel.md. */
import { v } from "convex/values";

import { components, internal } from "./_generated/api";
import { internalAction } from "./_generated/server";
import { sendInvitationEmail } from "./lib/email";
import { getEnv } from "./lib/env";

/** Waits of 2, 4, 8, 16 and 32 seconds: longer than a full batch takes to go out. */
const MAX_RETRIES = 5;
const RETRY_BASE_MS = 2000;

/**
 * Takes the id, not the address: Convex keeps a scheduled call's arguments for days, and an
 * invitation revoked or accepted before its turn must send nothing.
 *
 * A refusal for pace is tried again: other batches and the account emails share the provider's
 * limit, so spacing one batch cannot rule it out. Any other refusal needs a person.
 */
export const sendEmail = internalAction({
  args: { invitationId: v.string(), retries: v.optional(v.number()) },
  returns: v.null(),
  handler: async (ctx, { invitationId, retries = 0 }): Promise<null> => {
    const invitation = (await ctx.runQuery(components.adminKit.store.read, {
      op: "findOne",
      model: "peopleInvitation",
      where: [{ field: "id", value: invitationId }],
    })) as { email: string; status: string } | null;
    if (invitation?.status !== "pending") return null;
    const refusal = await sendInvitationEmail(getEnv(), {
      id: invitationId,
      email: invitation.email,
    });
    if (refusal === "rate_limit_exceeded" && retries < MAX_RETRIES) {
      // The random part keeps emails refused together from coming back together.
      const wait = RETRY_BASE_MS * 2 ** retries + Math.random() * 1000;
      await ctx.scheduler.runAfter(wait, internal.invitations.sendEmail, {
        invitationId,
        retries: retries + 1,
      });
    }
    return null;
  },
});
