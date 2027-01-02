/**
 * The Admin Kit People add-on over Kaipu's accounts, and the kit's invitations as the sign-up
 * gate reads them. See features/ops-panel.md.
 */
import type { IdentityUserRef } from "niway-admin-kit";
import { peopleDefinition, type PeopleDefinition } from "niway-admin-kit/people/definition";
import { convexHost, createConvexComponentStore } from "niway-admin-kit-convex";

import { components, internal } from "../_generated/api";
import type { ActionCtx, MutationCtx, QueryCtx } from "../_generated/server";
import { identity, type AdminKitCtx } from "../identity";
import { buildSignUpUrl } from "./email";
import { getAdminKitSecret, getEnv, getOpsSecret } from "./env";
import { peopleDirectory } from "./peopleDirectory";
import { personFacts, type PersonFacts } from "./personFacts";
import { MAX_INVITES } from "./signupGate";

export const adminKitHost = convexHost<AdminKitCtx>({
  store: createConvexComponentStore<AdminKitCtx>(components.adminKit),
  identity,
  secret: () => getAdminKitSecret() ?? getOpsSecret() ?? "",
});

const PLAN_DATE = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});

interface PlanEvent {
  id: string;
  kind: "granted" | "renewed" | "revoked";
  periodEnd: number | null;
  note: string | null;
  createdAt: number;
}

/** The panel shows a host's event exactly as written. */
function planEventText({ kind, periodEnd }: PlanEvent): string {
  if (kind === "revoked") return "Pro removed";
  const until = periodEnd === null ? "with no end date" : `until ${PLAN_DATE.format(periodEnd)}`;
  return `${kind === "granted" ? "Pro given" : "Pro extended"} ${until}`;
}

// Annotated, or its type would depend on the functions that import this module.
const definition: PeopleDefinition<AdminKitCtx, PersonFacts> = peopleDefinition<
  AdminKitCtx,
  PersonFacts
>({
  host: {
    ...adminKitHost,
    /**
     * The add-on asks this only to refuse inviting an address that is taken. A block outlives a
     * deleted account, and its address must not look invited while sign-up refuses it.
     */
    async findUserByEmail(ctx, email): Promise<IdentityUserRef | null> {
      const user = await adminKitHost.findUserByEmail!(ctx, email);
      if (user) return user;
      const rule: string | null = await ctx.runQuery(internal.accessRules.ruleFor, { email });
      return rule === "blocked" ? { id: `blocked:${email}`, email, name: null } : null;
    },
  },
  directory: peopleDirectory,
  sessions: true,
  tags: true,
  notes: true,
  accountExport: true,
  accountDeletion: {
    // Why only this token: features/ops-panel.md, "Ops checks the fresh sign-in".
    confirm: (_ctx, { actorId }) => actorId === "token:ops",
    protect: (_ctx, user) => getEnv().adminUserIds.includes(user.id),
  },
  maxBatchSize: MAX_INVITES,
  async enrich(ctx, users) {
    const facts = await personFacts(
      ctx,
      users.map((user) => user.id),
    );
    return new Map(users.map((user, index) => [user.id, facts[index]!]));
  },
  async activity(ctx, { userId }) {
    const events: PlanEvent[] = await ctx.runQuery(internal.subscriptions.history, { userId });
    return events.map((event) => ({
      id: event.id,
      source: "Plan",
      event: planEventText(event),
      occurredAt: new Date(event.createdAt),
      subject: event.note,
    }));
  },
});

/** Resend accepts two requests a second on its lowest limit. */
export const INVITATION_EMAIL_SPACING_MS = 600;

/**
 * One scheduled email per new invitation. Sending them here would outlast the panel's 5 s timeout
 * on a full batch, and a command runs in a mutation, which cannot call the network.
 */
async function emailInvitations(
  ctx: Pick<ActionCtx | MutationCtx, "scheduler">,
  created: readonly { id: string }[],
): Promise<void> {
  if (!getEnv().email) return;
  await Promise.all(
    created.map(({ id }, index) =>
      ctx.scheduler.runAfter(index * INVITATION_EMAIL_SPACING_MS, internal.invitations.sendEmail, {
        invitationId: id,
      }),
    ),
  );
}

export const people = {
  ...definition,
  routes: definition.routes.map((route) => {
    if (route.id === "peopleInvite") {
      return {
        ...route,
        async handler(args: Parameters<typeof definition.route.peopleInvite.handler>[0]) {
          const result = await definition.route.peopleInvite.handler(args);
          await emailInvitations(args.ctx, result.created);
          return result;
        },
      };
    }
    return route.id === "peopleConfig"
      ? {
          ...route,
          // Per request: a deployment's variables cannot be read while the routes load.
          async handler(args: Parameters<typeof definition.route.peopleConfig.handler>[0]) {
            const { signup, siteUrl } = getEnv();
            return {
              ...(await definition.route.peopleConfig.handler(args)),
              invitationMode: signup.mode === "open" ? "open" : "invite-only",
              signUpUrl: buildSignUpUrl(siteUrl),
            };
          },
        }
      : route;
  }),
};

/** The add-on's calls need only `runQuery` and `runMutation`, and run in the caller's transaction. */
const kitCtx = (ctx: QueryCtx | MutationCtx) => ctx as unknown as AdminKitCtx;

export const isInvited = (ctx: QueryCtx | MutationCtx, email: string): Promise<boolean> =>
  definition.service.isInvited(kitCtx(ctx), email);

/** An account was created: its pending invitation is accepted, and linked to it. */
export const acceptInvitation = (
  ctx: MutationCtx,
  user: { id: string; email: string },
): Promise<void> => definition.service.userSignedUp(kitCtx(ctx), user);

/** An account is being deleted: its tags, the notes about it and its invitation go with it. */
export const forgetPerson = (ctx: MutationCtx, userId: string): Promise<void> =>
  definition.api.purgeUser(kitCtx(ctx), { userId });

/** Invites from a command, with no operator to record. */
export async function inviteByCommand(ctx: MutationCtx, emails: string[]) {
  const result = await definition.service.invite(kitCtx(ctx), emails, { id: "command", email: "" });
  await emailInvitations(ctx, result.created);
  return result;
}
