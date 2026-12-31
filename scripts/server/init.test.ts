import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";

import { runInit } from "./init";
import { ACCOUNT_ID, FakeWorld, FIRST_RUN, GOOD_KEY, GOOD_SECRET, SITE } from "./lib/fakes";

const BUCKET = "kaipu-happy-otter-123";

let world: FakeWorld;
let fetchSpy: ReturnType<typeof spyOn>;

beforeEach(() => {
  world = new FakeWorld();
  fetchSpy = spyOn(globalThis, "fetch").mockImplementation(world.fetch as typeof fetch);
});

afterEach(() => {
  fetchSpy.mockRestore();
  world.remove();
});

/** No secret in an argument, where other programs could read it, or on screen. */
function expectNoSecretShown(...extra: string[]): void {
  const secrets = [GOOD_KEY, GOOD_SECRET, ...extra];
  const stored = world.variables.get("BETTER_AUTH_SECRET");
  if (stored) secrets.push(stored);
  const argv = world.calls.map((call) => call.command.join(" ")).join("\n");
  const screen = world.output.join("\n");
  for (const secret of secrets) {
    expect(argv).not.toContain(secret);
    expect(screen).not.toContain(secret);
  }
}

describe("server:init", () => {
  it("creates a server from nothing and prints its address", async () => {
    const { context } = world.context({}, FIRST_RUN);

    expect(await runInit(context)).toBe(true);

    expect(Object.fromEntries(world.variables)).toMatchObject({
      SERVER_NAME: "Kaipu",
      SIGNUP_MODE: "allowlist",
      R2_ENDPOINT: `https://${ACCOUNT_ID}.r2.cloudflarestorage.com`,
      R2_BUCKET: BUCKET,
      R2_ACCESS_KEY_ID: GOOD_KEY,
      R2_SECRET_ACCESS_KEY: GOOD_SECRET,
      KAIPU_DEPLOYED_COMMIT: world.head,
    });
    expect(world.invites).toEqual(new Set(["owner@example.com"]));
    expect(Buffer.from(world.variables.get("BETTER_AUTH_SECRET")!, "base64")).toHaveLength(32);
    // Neither limit is turned on, and no email provider or Google is set up.
    for (const name of ["PLANS_ENFORCED", "STORAGE_QUOTA_ENFORCED", "EMAIL_PROVIDER"]) {
      expect(world.variables.has(name)).toBe(false);
    }
    expect(world.cors.get(BUCKET)).toEqual([SITE]);
    expect(world.objects.size).toBe(0);
    const screen = world.output.join("\n");
    expect(screen).toContain(`Your Kaipu server is ready: ${SITE}`);
    expect(screen).toContain(`${SITE}/auth/signup`);
    expect(screen).toContain("asks for a payment method");
    expect(screen).toContain("nobody can reset a password");
    expectNoSecretShown();
  });

  it("checks the deployment itself after deploying, not the website SITE_URL names", async () => {
    world.variables.set("SITE_URL", "https://website.example");
    world.website = { host: "website.example", up: false };

    expect(await runInit(world.context({}, FIRST_RUN).context)).toBe(true);

    expect(world.output.join("\n")).toContain(
      "Your Kaipu server is ready: https://website.example",
    );
  });

  it("sets every variable before the first deploy, through standard input", async () => {
    await runInit(world.context({}, FIRST_RUN).context);

    const lines = world.calls.map((call) => call.command.join(" "));
    const deploy = lines.indexOf("convex deploy --yes --codegen disable");
    const lastSecretSet = lines.indexOf("convex env set R2_SECRET_ACCESS_KEY --prod");
    expect(lastSecretSet).toBeGreaterThan(-1);
    expect(deploy).toBeGreaterThan(lastSecretSet);
    expect(world.calls[lastSecretSet]!.input).toBe(GOOD_SECRET);
    expect(lines).toContain("static-hosting upload --prod");
    const invite = lines.findIndex((line) => line.includes("accessRules:invite"));
    expect(invite).toBeGreaterThan(deploy);
  });

  it("changes no variable and no bucket on a second run, and asks for no key", async () => {
    await runInit(world.context({}, FIRST_RUN).context);
    const before = new Map(world.variables);
    world.calls.length = 0;

    const { context, asked } = world.context();
    expect(await runInit(context)).toBe(true);

    expect(world.variables).toEqual(before);
    expect(world.changes()).toEqual([
      "convex deploy --yes --codegen disable",
      "static-hosting upload --prod",
    ]);
    expect(asked.join("\n")).not.toContain("Key");
    expect(asked.join("\n")).not.toContain("Email addresses");
    expect(world.calls.map((call) => call.command.join(" ")).join("\n")).not.toContain(
      "accessRules:invite",
    );
    expectNoSecretShown();
  });

  it("repeats with --yes and no terminal", async () => {
    await runInit(world.context({}, FIRST_RUN).context);
    const before = new Map(world.variables);

    const { context, asked } = world.context({ yes: true }, {}, false);

    expect(await runInit(context)).toBe(true);
    expect(asked).toEqual([]);
    expect(world.variables).toEqual(before);
  });

  it("asks nothing on a second run once an invitation is consumed", async () => {
    await runInit(world.context({}, FIRST_RUN).context);
    world.invites.clear();
    world.userEmails.add("owner@example.com");
    world.calls.length = 0;

    const { context, asked } = world.context({ yes: true }, {}, false);

    expect(await runInit(context)).toBe(true);
    expect(asked).toEqual([]);
    expect(world.invites.size).toBe(0);
    expect(world.calls.map((call) => call.command.join(" ")).join("\n")).not.toContain(
      "accessRules:invite",
    );
  });

  it("refuses an invalid address or a batch over 50 before inviting", async () => {
    const tooMany = Array.from({ length: 51 }, (_, i) => `person-${i}@example.com`).join(", ");
    const answers = {
      ...FIRST_RUN,
      "Email addresses": ["a@b.c", tooMany, "owner@example.com"],
    };

    expect(await runInit(world.context({}, answers).context)).toBe(true);

    expect(world.invites).toEqual(new Set(["owner@example.com"]));
    const screen = world.output.join("\n");
    expect(screen).toContain("Not an email address: a@b.c");
    expect(screen).toContain("at most 50");
  });

  it("refuses an invalid address on the follow-up invitation prompt", async () => {
    await runInit(world.context({}, FIRST_RUN).context);
    const before = new Set(world.invites);
    const answers = { "More email addresses": ["a@b.c", ""] };

    expect(await runInit(world.context({}, answers).context)).toBe(true);

    expect(world.invites).toEqual(before);
    expect(world.output.join("\n")).toContain("Not an email address: a@b.c");
  });

  it("asks nothing in open mode, even with no account or invitation", async () => {
    world.variables.set("SIGNUP_MODE", "open");
    await runInit(world.context({}, FIRST_RUN).context);
    world.invites.clear();
    world.calls.length = 0;

    const { context, asked } = world.context({ yes: true }, {}, false);

    expect(await runInit(context)).toBe(true);
    expect(asked).toEqual([]);
    expect(world.invites.size).toBe(0);
    expect(world.output.join("\n")).toContain("Anyone can create an account");
  });

  for (const stop of [
    "env set SERVER_NAME",
    "env set BETTER_AUTH_SECRET",
    "accessRules:invite",
    "r2 bucket create",
    "cors set",
    "env set R2_ACCESS_KEY_ID",
    "convex deploy",
    "static-hosting upload",
  ]) {
    it(`continues after a run that stopped at "${stop}"`, async () => {
      world.failAt = stop;
      await expect(runInit(world.context({}, FIRST_RUN).context)).rejects.toThrow("failed");
      const secret = world.variables.get("BETTER_AUTH_SECRET");
      world.failAt = null;

      expect(await runInit(world.context({}, FIRST_RUN).context)).toBe(true);

      expect(world.variables.get("R2_SECRET_ACCESS_KEY")).toBe(GOOD_SECRET);
      if (secret) expect(world.variables.get("BETTER_AUTH_SECRET")).toBe(secret);
      expectNoSecretShown();
    });
  }

  it("keeps a secret that is already there", async () => {
    world.variables.set("BETTER_AUTH_SECRET", "kept-secret-kept-secret-kept-secret");

    await runInit(world.context({}, FIRST_RUN).context);

    expect(world.variables.get("BETTER_AUTH_SECRET")).toBe("kept-secret-kept-secret-kept-secret");
    expect(world.calls.map((c) => c.command.join(" "))).not.toContain(
      "convex env set BETTER_AUTH_SECRET --prod",
    );
  });

  it("uses a bucket that already exists and keeps CORS that already fits", async () => {
    world.buckets.add(BUCKET);
    world.cors.set(BUCKET, [SITE]);

    expect(await runInit(world.context({}, FIRST_RUN).context)).toBe(true);

    expect(world.changes().join("\n")).not.toMatch(/bucket create|cors set/);
  });

  it("asks before replacing CORS rules somebody else set, and stops on no", async () => {
    world.buckets.add(BUCKET);
    world.cors.set(BUCKET, ["https://other.example.com"]);

    await expect(runInit(world.context({}, FIRST_RUN).context)).rejects.toThrow("CORS rule");

    expect(world.cors.get(BUCKET)).toEqual(["https://other.example.com"]);
  });

  it("asks before replacing CORS output it does not understand", async () => {
    world.buckets.add(BUCKET);
    world.corsText.set(BUCKET, "rule 1: https://other.example.com may PUT\n");

    await expect(runInit(world.context({}, FIRST_RUN).context)).rejects.toThrow("CORS rule");

    expect(world.changes().join("\n")).not.toContain("cors set");
    expect(world.output.join("\n")).toContain("rule 1: https://other.example.com");
  });

  it("does not count a rule that refuses the upload's headers", async () => {
    world.buckets.add(BUCKET);
    world.corsText.set(
      BUCKET,
      `allowed_origins:  ${SITE}\nallowed_methods:  GET, HEAD, PUT\nallowed_headers:  content-type\n`,
    );

    await expect(runInit(world.context({}, FIRST_RUN).context)).rejects.toThrow("CORS rule");
  });

  it("opens the token page without waiting for the opener", async () => {
    await runInit(world.context({}, FIRST_RUN).context);

    const opener = world.calls.find((call) => call.command.join(" ").includes("/r2/api-tokens"));
    expect(opener?.background).toBe(true);
  });

  it("keeps the secret when the variable names come on CRLF lines", async () => {
    await runInit(world.context({}, FIRST_RUN).context);
    const secret = world.variables.get("BETTER_AUTH_SECRET");
    world.newline = "\r\n";

    await runInit(world.context().context);

    expect(world.variables.get("BETTER_AUTH_SECRET")).toBe(secret);
  });

  it("refuses a deploy key in the environment before doing anything", async () => {
    world.env.CONVEX_DEPLOY_KEY = "prod:other-deployment-1|key";

    for (const flags of [{}, { dryRun: true }]) {
      await expect(runInit(world.context(flags, FIRST_RUN).context)).rejects.toThrow(
        "CONVEX_DEPLOY_KEY",
      );
    }

    expect(world.calls.map((call) => call.command[0])).toEqual(["node", "node"]);
    expect(world.output.join("\n")).not.toContain("Target:");
  });

  it("refuses --dev when the linked deployment is a production one", async () => {
    world.linkProject("prod:happy-otter-123");

    await expect(runInit(world.context({ dev: true }, FIRST_RUN).context)).rejects.toThrow(
      "not a development deployment",
    );

    expect(world.changes()).toEqual([]);
    expect(world.output.join("\n")).not.toContain("Target:");
  });

  it("asks again after wrong keys and saves only keys that work", async () => {
    const answers = {
      ...FIRST_RUN,
      "Access Key ID": ["wrong-access-key-id", GOOD_KEY],
      "Secret Access Key": ["wrong-secret-access-key", GOOD_SECRET],
    };

    expect(await runInit(world.context({}, answers).context)).toBe(true);

    expect(world.output.join("\n")).toContain("R2 refused the keys");
    expect(world.variables.get("R2_ACCESS_KEY_ID")).toBe(GOOD_KEY);
    expectNoSecretShown("wrong-access-key-id", "wrong-secret-access-key");
  });

  it("gives up after three wrong keys without setting or deploying anything of R2", async () => {
    const answers = {
      ...FIRST_RUN,
      "Access Key ID": "wrong-access-key-id",
      "Secret Access Key": "wrong-secret-access-key",
    };

    await expect(runInit(world.context({}, answers).context)).rejects.toThrow("three times");

    expect(world.variables.has("R2_ACCESS_KEY_ID")).toBe(false);
    expect(world.deployed).toBe(false);
    expectNoSecretShown("wrong-access-key-id", "wrong-secret-access-key");
  });

  it("asks for new keys when the saved ones stop working", async () => {
    await runInit(world.context({}, FIRST_RUN).context);
    world.variables.set("R2_SECRET_ACCESS_KEY", "revoked-secret-access-key");
    world.variables.set("R2_ACCESS_KEY_ID", "revoked-access-key-id");

    expect(await runInit(world.context({}, FIRST_RUN).context)).toBe(true);

    expect(world.variables.get("R2_ACCESS_KEY_ID")).toBe(GOOD_KEY);
    expectNoSecretShown("revoked-secret-access-key", "revoked-access-key-id");
  });

  it("is an error without a terminal, not a wait", async () => {
    const { context, asked } = world.context({}, {}, false);

    await expect(runInit(context)).rejects.toThrow("no terminal");

    expect(asked).toEqual([]);
    expect(world.changes()).toEqual([]);
  });

  it("leaves the bucket alone without a terminal, where no key can be pasted", async () => {
    const failure = await runInit(world.context({ yes: true }, {}, false).context).catch(
      (error: Error) => error.message,
    );

    expect(failure).toContain("Access Key ID");
    expect(failure).not.toContain("--yes");

    expect(world.changes().join("\n")).not.toMatch(/bucket create|cors set|deploy/);
  });

  it("fails after the deploy with the invite command when nobody can sign up and there is no terminal", async () => {
    await runInit(world.context({}, FIRST_RUN).context);
    world.invites.clear();
    world.deployed = false;
    world.uploaded = false;

    const failure = await runInit(world.context({ yes: true }, {}, false).context).catch(
      (error: Error) => error.message,
    );

    expect(world.deployed).toBe(true);
    expect(failure).toContain("The server is deployed");
    expect(failure).toContain("bun run server:init in a terminal");
    expect(failure).toContain("accessRules:invite");
  });

  it("names --dev in the post-deploy invite error on a development run", async () => {
    await runInit(world.context({ dev: true }, FIRST_RUN).context);
    world.invites.clear();
    world.deployed = false;
    world.uploaded = false;

    const failure = await runInit(world.context({ dev: true, yes: true }, {}, false).context).catch(
      (error: Error) => error.message,
    );

    expect(failure).toContain("bun run server:init --dev");
    expect(failure).toContain("npx convex run accessRules:invite");
    expect(failure).not.toContain("--prod");
  });

  it("says the server is deployed and prints the invite command when the invite call fails", async () => {
    world.failAt = "accessRules:invite";

    const failure = await runInit(world.context({}, FIRST_RUN).context).catch(
      (error: Error) => error.message,
    );

    expect(world.deployed).toBe(true);
    expect(failure).toContain("The server is deployed");
    expect(failure).toContain("npx convex run --prod accessRules:invite");
  });

  it("signs in to Convex, links a project and signs in to Cloudflare when needed", async () => {
    world.convexLoggedIn = false;
    world.cloudflareLoggedIn = false;
    world.unlinkProject();

    expect(await runInit(world.context({}, FIRST_RUN).context)).toBe(true);

    expect(world.changes()).toEqual(
      expect.arrayContaining(["convex login", "convex init", "wrangler login"]),
    );
  });

  it("refuses a backend on this machine", async () => {
    world.linkProject("anonymous:anonymous-kaipu");

    await expect(runInit(world.context({}, FIRST_RUN).context)).rejects.toThrow("this machine");

    expect(world.changes()).toEqual([]);
  });

  it("sets up Google after showing its redirect URI", async () => {
    const answers = {
      ...FIRST_RUN,
      "Set up Google": "y",
      "Google client id": "client-id.apps.googleusercontent.com",
      "Google client secret": "google-client-secret-value",
    };
    const { context } = world.context({}, answers);
    let shownBeforeAsking = false;
    const ask = context.prompter.text.bind(context.prompter);
    context.prompter.text = (question, options) => {
      if (question === "Google client id") {
        shownBeforeAsking = world.output.join("\n").includes(`${SITE}/api/auth/callback/google`);
      }
      return ask(question, options);
    };

    await runInit(context);

    expect(shownBeforeAsking).toBe(true);
    expect(world.variables.get("GOOGLE_CLIENT_SECRET")).toBe("google-client-secret-value");
    expectNoSecretShown("google-client-secret-value");
  });

  const GOOGLE = {
    ...FIRST_RUN,
    "Set up Google": "y",
    "Google client id": "client-id.apps.googleusercontent.com",
    "Google client secret": "google-client-secret-value",
  };

  it("sets the Google id and secret in one change", async () => {
    await runInit(world.context({}, GOOGLE).context);

    const sets = world.calls.filter((call) => call.input?.includes("GOOGLE_CLIENT"));
    expect(sets).toHaveLength(1);
    expect(sets[0]!.command).toEqual(["convex", "env", "set", "--force", "--prod"]);
  });

  it("continues after a run that stopped while setting up Google", async () => {
    world.failAt = "env set --force";
    const failure = await runInit(world.context({}, GOOGLE).context).catch(
      (error: Error) => error.message,
    );
    expect(failure).toContain("[redacted]");
    expect(failure).not.toContain("google-client-secret-value");
    expect([...world.variables.keys()].filter((name) => name.startsWith("GOOGLE"))).toEqual([]);
    world.failAt = null;

    expect(await runInit(world.context({}, GOOGLE).context)).toBe(true);
    expect(world.variables.get("GOOGLE_CLIENT_SECRET")).toBe("google-client-secret-value");
  });

  for (const [present, missing] of [
    ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"],
    ["GOOGLE_CLIENT_SECRET", "GOOGLE_CLIENT_ID"],
  ]) {
    it(`completes a server that has ${present} without ${missing}`, async () => {
      world.variables.set(present!, "already-there-value");

      await runInit(world.context({}, GOOGLE).context);

      expect(world.variables.get(missing!)).toBeDefined();
    });
  }

  it("never reads a secret back to compare it before saving", async () => {
    const answers = {
      ...GOOGLE,
      "with Resend": "y",
      "Resend API key": "re_fake_resend_api_key",
      Sender: "Kaipu <noreply@example.com>",
    };
    await runInit(world.context({}, answers).context);
    await runInit(world.context({}, answers).context);

    const read = world.calls
      .map((call) => call.command.join(" "))
      .filter((line) => line.startsWith("convex env get"))
      .map((line) => line.split(" ")[3]);
    for (const name of ["BETTER_AUTH_SECRET", "GOOGLE_CLIENT_SECRET", "RESEND_API_KEY"]) {
      expect(read).not.toContain(name);
    }
    // The R2 keys are read once, on the second run, to prove that they still work.
    expect(read.filter((name) => name === "R2_SECRET_ACCESS_KEY")).toHaveLength(1);
  });

  it("sets up Resend and names the provider last", async () => {
    const answers = {
      ...FIRST_RUN,
      "with Resend": "y",
      "Resend API key": "re_fake_resend_api_key",
      Sender: "Kaipu <noreply@example.com>",
    };

    await runInit(world.context({}, answers).context);

    const sets = world.changes().filter((line) => /RESEND|AUTH_EMAIL|EMAIL_PROVIDER/.test(line));
    expect(sets.at(-1)).toBe("convex env set EMAIL_PROVIDER --prod");
    expect(world.variables.get("EMAIL_PROVIDER")).toBe("resend");
    expectNoSecretShown("re_fake_resend_api_key");
  });

  it("targets the development deployment with --dev", async () => {
    await runInit(world.context({ dev: true }, FIRST_RUN).context);

    const lines = world.calls.map((call) => call.command.join(" "));
    expect(lines).toContain("convex dev --once --codegen disable");
    expect(lines).toContain("static-hosting upload");
    expect(lines.join("\n")).not.toContain("--prod");
  });

  it("uses the jurisdiction's endpoint and bucket commands", async () => {
    const eu = `https://${ACCOUNT_ID}.eu.r2.cloudflarestorage.com`;

    await runInit(world.context({ jurisdiction: "eu" }, FIRST_RUN).context);

    expect(world.variables.get("R2_ENDPOINT")).toBe(eu);
    expect(world.calls.map((c) => c.command.join(" "))).toContain(
      `wrangler r2 bucket create ${BUCKET} -J eu`,
    );
  });

  it("only prints the plan with --dry-run", async () => {
    const { context, asked } = world.context({ dryRun: true });

    expect(await runInit(context)).toBe(true);

    expect(asked).toEqual([]);
    expect(world.calls.map((call) => call.command[0])).toEqual(["node"]);
    expect(world.output.join("\n")).toContain("Nothing was changed.");
  });

  it("removes a secret that a failing command repeats", async () => {
    world.failAt = "env set R2_SECRET_ACCESS_KEY";

    const failure = await runInit(world.context({}, FIRST_RUN).context).catch(
      (error: Error) => error.message,
    );

    expect(failure).toContain("Setting R2_SECRET_ACCESS_KEY failed");
    expect(failure).toContain("[redacted]");
    expect(failure).not.toContain(GOOD_SECRET);
  });
});
