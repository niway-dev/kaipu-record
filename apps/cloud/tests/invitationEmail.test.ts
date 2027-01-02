/** The email an invited address gets, from the panel's route and from the invite command. */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { internal } from "../convex/_generated/api";
import {
  deployment,
  EMAIL_ENV,
  events,
  network,
  setupTestDeployment,
  SITE,
  type Deployment,
} from "./helpers";

setupTestDeployment(EMAIL_ENV);

const SECRET = "ops-secret-ops-secret-ops-secret-01";

beforeEach(() => {
  vi.stubEnv("OPS_API_SECRET", SECRET);
  vi.useFakeTimers();
});

async function post(t: Deployment, path: string, body: object) {
  const response = await t.fetch(`/api/admin-kit/people/invitations/${path}`, {
    method: "POST",
    headers: { authorization: `Bearer ${SECRET}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  expect(response.status).toBe(200);
  return (await response.json()) as { created: { id: string; email: string }[] };
}

const invite = (t: Deployment, ...emails: string[]) => post(t, "create", { emails });
const sendAll = (t: Deployment) => t.finishAllScheduledFunctions(vi.runAllTimers);
const recipients = () => network.emails.map(({ to }) => to);

describe("invitation email", () => {
  it("is sent in both languages, with the sign-up link and the invited address", async () => {
    const t = deployment();
    const { created } = await invite(t, " New@Example.com ");
    await sendAll(t);

    expect(network.emails).toMatchObject([
      { to: "new@example.com", subject: "You're invited to Kaipu / Te invitaron a Kaipu" },
    ]);
    const { text } = network.emails[0]!;
    expect(text).toContain(`${SITE}/auth/signup`);
    expect(text).toContain("create your account with this address: new@example.com");
    expect(text).toContain("crea tu cuenta con esta dirección: new@example.com");
    expect(events()).toMatchObject([
      {
        name: "auth.email.sent",
        template: "invitation",
        invitationId: created[0]!.id,
      },
    ]);
    expect(network.logs.join()).not.toContain("new@example.com");
  });

  it("goes only to new invitations", async () => {
    const t = deployment();
    await invite(t, "twice@example.com");
    await sendAll(t);
    await invite(t, "twice@example.com", "fresh@example.com");
    await sendAll(t);
    expect(recipients()).toEqual(["twice@example.com", "fresh@example.com"]);
  });

  it("is not sent once the invitation is revoked", async () => {
    const t = deployment();
    const { created } = await invite(t, "new@example.com");
    await post(t, "revoke", { ids: [created[0]!.id] });
    await sendAll(t);
    expect(network.emails).toEqual([]);
  });

  it("is spaced out for the provider's rate limit", async () => {
    const t = deployment();
    await invite(t, "a@example.com", "b@example.com", "c@example.com");
    const times = await t.run(async (ctx) =>
      (await ctx.db.system.query("_scheduled_functions").collect())
        .map((job) => job.scheduledTime)
        .sort((a, b) => a - b),
    );
    expect(times.map((time) => time - times[0]!)).toEqual([0, 600, 1200]);
    await sendAll(t);
    expect(recipients()).toHaveLength(3);
  });

  it("is sent by the invite command too", async () => {
    const t = deployment();
    await t.mutation(internal.accessRules.invite, { emails: ["new@example.com"] });
    await sendAll(t);
    expect(recipients()).toEqual(["new@example.com"]);
  });

  it("keeps the invitation when the provider refuses, and logs it", async () => {
    network.emailFails = true;
    const t = deployment();
    const { created } = await invite(t, "new@example.com");
    await sendAll(t);
    expect(events()).toMatchObject([
      {
        name: "auth.email.failed",
        template: "invitation",
        invitationId: created[0]!.id,
      },
    ]);
    expect(await t.query(internal.accessRules.ruleFor, { email: "new@example.com" })).toBe(
      "invited",
    );
  });

  it("is tried again when the provider refuses it for pace", async () => {
    network.emailRateLimited = 2;
    const t = deployment();
    await invite(t, "new@example.com");
    await sendAll(t);
    expect(recipients()).toEqual(["new@example.com"]);
    expect(events().map(({ name }) => name)).toEqual([
      "auth.email.failed",
      "auth.email.failed",
      "auth.email.sent",
    ]);
  });

  it("gives up after five retries", async () => {
    network.emailRateLimited = 100;
    const t = deployment();
    await invite(t, "new@example.com");
    await sendAll(t);
    expect(events()).toHaveLength(6);
    expect(recipients()).toEqual([]);
  });

  it("schedules nothing on a server with no email provider", async () => {
    vi.stubEnv("EMAIL_PROVIDER", "none");
    const t = deployment();
    const { created } = await invite(t, "new@example.com");
    expect(created).toHaveLength(1);
    const jobs = await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
    expect(jobs).toEqual([]);
  });
});
