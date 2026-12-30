/** `ICloudAccessRepository`: who may upload, and the operator's switch for new uploads. */
import { v } from "convex/values";

import { internalMutation, internalQuery } from "../_generated/server";
import { authComponent } from "../auth";
import { getEnv } from "../lib/env";

/**
 * A verified email, except on a deployment that sends no email (`EMAIL_PROVIDER=none`): nobody
 * there could ever verify one.
 */
export const hasAccess = internalQuery({
  args: { userId: v.string() },
  returns: v.boolean(),
  handler: async (ctx, { userId }) => {
    const user = await authComponent.getAnyUserById(ctx, userId);
    if (!user) return false;
    return getEnv().email === null || user.emailVerified === true;
  },
});

/** A missing row means uploads are enabled: the switch works without any setup. */
export const getControl = internalQuery({
  args: {},
  returns: v.object({ uploadsEnabled: v.boolean() }),
  handler: async (ctx) => {
    const control = await ctx.db.query("cloudControl").first();
    return { uploadsEnabled: control?.uploadsEnabled ?? true };
  },
});

export const setUploadsEnabled = internalMutation({
  args: { enabled: v.boolean() },
  returns: v.null(),
  handler: async (ctx, { enabled }) => {
    const control = await ctx.db.query("cloudControl").first();
    const changes = { uploadsEnabled: enabled, updatedAt: Date.now() };
    if (control) await ctx.db.patch(control._id, changes);
    else await ctx.db.insert("cloudControl", { id: "global", ...changes });
    return null;
  },
});
