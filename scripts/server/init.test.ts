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
      SIGNUP_ALLOWED_EMAILS: "owner@example.com",
      R2_ENDPOINT: `https://${ACCOUNT_ID}.r2.cloudflarestorage.com`,
      R2_BUCKET: BUCKET,
      R2_ACCESS_KEY_ID: GOOD_KEY,
      R2_SECRET_ACCESS_KEY: GOOD_SECRET,
      KAIPU_DEPLOYED_COMMIT: world.head,
    });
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

  it("sets every variable before the first deploy, through standard input", async () => {
    await runInit(world.context({}, FIRST_RUN).context);

    const lines = world.calls.map((call) => call.command.join(" "));
    const deploy = lines.indexOf("convex deploy --yes --codegen disable");
    const lastSecretSet = lines.indexOf("convex env set R2_SECRET_ACCESS_KEY --prod");
    expect(lastSecretSet).toBeGreaterThan(-1);
    expect(deploy).toBeGreaterThan(lastSecretSet);
    expect(world.calls[lastSecretSet]!.input).toBe(GOOD_SECRET);
    expect(lines).toContain("static-hosting upload --prod");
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

  for (const stop of [
    "env set SERVER_NAME",
    "env set SIGNUP_ALLOWED_EMAILS",
    "env set BETTER_AUTH_SECRET",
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
    world.variables.set("SIGNUP_ALLOWED_EMAILS", "owner@example.com");

    await expect(runInit(world.context({ yes: true }, {}, false).context)).rejects.toThrow(
      "Access Key ID",
    );

    expect(world.changes().join("\n")).not.toMatch(/bucket create|cors set|deploy/);
  });

  it("is an error without a terminal when --yes has no answer to accept", async () => {
    await expect(runInit(world.context({ yes: true }, {}, false).context)).rejects.toThrow(
      "Email addresses",
    );
    expect(world.variables.has("SIGNUP_ALLOWED_EMAILS")).toBe(false);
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
