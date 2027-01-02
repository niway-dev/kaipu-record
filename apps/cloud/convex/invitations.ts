/** The email an invited address gets. See features/ops-panel.md. */
import { v } from "convex/values";

import { components } from "./_generated/api";
import { internalAction } from "./_generated/server";
import { sendInvitationEmail } from "./lib/email";
import { getEnv } from "./lib/env";

/**
 * Takes the id, not the address: Convex keeps a scheduled call's arguments for days, and an
 * invitation revoked or accepted before its turn must send nothing.
 */
export const sendEmail = internalAction({
  args: { invitationId: v.string() },
  returns: v.null(),
  handler: async (ctx, { invitationId }) => {
    const invitation = (await ctx.runQuery(components.adminKit.store.read, {
      op: "findOne",
      model: "peopleInvitation",
      where: [{ field: "id", value: invitationId }],
    })) as { email: string; status: string } | null;
    if (invitation?.status === "pending") {
      await sendInvitationEmail(getEnv(), { id: invitationId, email: invitation.email });
    }
    return null;
  },
});
