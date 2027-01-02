import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { pushDev, pushProd } from "./env-push";
import { ACCOUNT_ID, FakeWorld, GOOD_KEY, GOOD_SECRET } from "./lib/fakes";
import { CLOUD_VARIABLES, githubName, RETIRED_VARIABLES, valuesProblem } from "./lib/variables";
import { runRelease } from "./release";

const VALUES = {
  BETTER_AUTH_SECRET: "fake-auth-secret-that-is-long-enough",
  SERVER_NAME: "Kaipu Cloud",
  SIGNUP_MODE: "allowlist",
  R2_ACCOUNT_ID: ACCOUNT_ID,
  R2_BUCKET: "videos",
  R2_ACCESS_KEY_ID: GOOD_KEY,
  R2_SECRET_ACCESS_KEY: GOOD_SECRET,
};
const KEY = "prod:happy-otter-123|fake-deploy-key";
const ADDRESSES = {
  MAIN_VITE_SERVER_URL: "https://kaipu.app",
  MAIN_VITE_WEB_URL: "https://kaipu.app",
};

let world: FakeWorld;
let fetchSpy: ReturnType<typeof spyOn>;

beforeEach(() => {
  world = new FakeWorld();
  world.buckets.add("videos");
  world.env = { ...VALUES, CONVEX_DEPLOY_KEY: KEY };
  world.infisical.set("dev/cloud", { ...VALUES });
  world.infisical.set("prod/cloud", { ...VALUES, CONVEX_DEPLOY_KEY: KEY });
  world.infisical.set("prod/kaipu-record", { ...ADDRESSES });
  fetchSpy = spyOn(globalThis, "fetch").mockImplementation(world.fetch as typeof fetch);
});

afterEach(() => {
  fetchSpy.mockRestore();
  world.remove();
});

const printed = () => world.output.join("\n");
const commands = () => world.calls.map((call) => call.command.join(" ")).join("\n");

function expectNoSecret(): void {
  for (const secret of [VALUES.BETTER_AUTH_SECRET, GOOD_SECRET, KEY]) {
    expect(printed()).not.toContain(secret);
    expect(commands()).not.toContain(secret);
  }
}

describe("release", () => {
  it("sets the variables, deploys with the key alone and checks", async () => {
    expect(await runRelease(world.context().context)).toBe(true);

    expect(world.changes()).toEqual([
      "convex env set --force",
      "convex deploy --yes --codegen disable",
      "static-hosting upload",
      "convex env set KAIPU_DEPLOYED_COMMIT",
    ]);
    expect(world.variables.get("R2_ENDPOINT")).toBe(
      `https://${ACCOUNT_ID}.r2.cloudflarestorage.com`,
    );
    expect(world.variables.has("R2_ACCOUNT_ID")).toBe(false);
    expect(world.variables.has("CONVEX_DEPLOY_KEY")).toBe(false);
    expectNoSecret();
  });

  it("removes a variable that left the source, and no other", async () => {
    world.variables.set("ADMIN_USER_IDS", "someone");
    world.variables.set("SOMETHING_ELSE", "kept");

    expect(await runRelease(world.context().context)).toBe(true);

    expect(world.variables.has("ADMIN_USER_IDS")).toBe(false);
    expect(world.variables.get("SOMETHING_ELSE")).toBe("kept");
  });

  it("removes a retired variable left on the deployment without printing its value", async () => {
    world.variables.set("SIGNUP_ALLOWED_EMAILS", "leftover@example.com");

    expect(await runRelease(world.context().context)).toBe(true);

    expect(world.variables.has("SIGNUP_ALLOWED_EMAILS")).toBe(false);
    expect(printed()).not.toContain("leftover@example.com");
    expect(commands()).not.toContain("leftover@example.com");
    expect(world.output.filter((line) => line.includes("not carried over"))).toHaveLength(1);
    expect(printed()).toContain("SIGNUP_ALLOWED_EMAILS was removed");
    expect(printed()).toContain("npx convex run --prod accessRules:invite");
    const remove = world.calls.findIndex((call) =>
      call.command.join(" ").includes("env remove SIGNUP_ALLOWED_EMAILS"),
    );
    const backend = world.calls.findIndex(
      (call) => call.command.join(" ") === "convex deploy --yes --codegen disable",
    );
    expect(remove).toBeGreaterThan(backend);
  });

  it("keeps a retired variable when the backend deploy fails", async () => {
    world.variables.set("SIGNUP_ALLOWED_EMAILS", "leftover@example.com");
    world.failAt = "convex deploy";

    await expect(runRelease(world.context().context)).rejects.toThrow("Deploying the backend");
    expect(world.variables.get("SIGNUP_ALLOWED_EMAILS")).toBe("leftover@example.com");
    expect(printed()).not.toContain("not carried over");
  });

  it("never leaves the server with half of a pair while it removes both", async () => {
    world.variables.set("GOOGLE_CLIENT_ID", "id");
    world.variables.set("GOOGLE_CLIENT_SECRET", "secret");
    world.failAt = "env remove GOOGLE_CLIENT_SECRET";

    await expect(runRelease(world.context().context)).rejects.toThrow("GOOGLE_CLIENT_SECRET");

    expect(world.variables.get("GOOGLE_CLIENT_ID")).toBeUndefined();
    expect(world.variables.get("GOOGLE_CLIENT_SECRET")).toBe("");
  });

  it("changes nothing when a required value is empty", async () => {
    world.env.BETTER_AUTH_SECRET = "";

    await expect(runRelease(world.context().context)).rejects.toThrow("missing BETTER_AUTH_SECRET");
    expect(world.changes()).toEqual([]);
  });

  it("changes nothing when the web app does not build", async () => {
    world.failAt = "bun run build";

    await expect(runRelease(world.context().context)).rejects.toThrow("Building the web app");
    expect(world.changes()).toEqual([]);
  });

  it("refuses a key of the other kind of deployment", async () => {
    world.env.CONVEX_DEPLOY_KEY = "dev:happy-otter-123|fake-deploy-key";

    await expect(runRelease(world.context().context)).rejects.toThrow("a prod deployment");
    expect(world.calls).toEqual([]);
  });

  it("fails when the server does not come up with the sign-up mode it was given", async () => {
    // The fake server always answers `allowlist`.
    world.env.SIGNUP_MODE = "open";

    expect(await runRelease(world.context().context)).toBe(false);
    expect(printed()).toContain("sign-up is allowlist, not open");
  });

  it("checks the deployment itself, not the website SITE_URL names", async () => {
    world.env.SITE_URL = "https://website.example";
    world.website = { host: "website.example", up: false };

    expect(await runRelease(world.context().context)).toBe(true);

    expect(world.variables.get("SITE_URL")).toBe("https://website.example");
    expect(printed()).toContain("✔ Discovery document");
    expect(printed()).toContain("✔ Web app");
    expect(printed()).toContain("✔ Sign-in options");
  });

  it("is given every variable by the workflow, from the right store", () => {
    const workflow = readFileSync(
      join(import.meta.dir, "../../.github/workflows/release-cloud.yml"),
      "utf8",
    );
    for (const [name, { plain }] of Object.entries(CLOUD_VARIABLES)) {
      expect(workflow).toContain(
        `${name}: \${{ ${plain ? "vars" : "secrets"}.${githubName(name)} }}\n`,
      );
    }
    for (const name of RETIRED_VARIABLES) expect(workflow).not.toContain(name);
  });
});

describe("valuesProblem", () => {
  it("applies the server's own rules and names no value", () => {
    expect(valuesProblem(VALUES)).toBeNull();
    expect(valuesProblem({ ...VALUES, GOOGLE_CLIENT_ID: "id" })).toContain("GOOGLE_CLIENT_SECRET");
    expect(valuesProblem({ ...VALUES, BETTER_AUTH_SECRET: "short-one" })).not.toContain(
      "short-one",
    );
    const unsendable = `${VALUES.BETTER_AUTH_SECRET}'\``;
    expect(valuesProblem({ ...VALUES, BETTER_AUTH_SECRET: unsendable })).toBe(
      "BETTER_AUTH_SECRET: A value cannot contain a line break, or both kinds of quote.",
    );
    expect(process.env.BETTER_AUTH_SECRET).not.toBe(VALUES.BETTER_AUTH_SECRET);
  });

  it.each(["OPS_API_SECRET", "WEB_PROXY_SECRET", "ADMIN_KIT_TOKEN", "ADMIN_KIT_SECRET"])(
    "refuses a %s too short for the server to use",
    (name) => {
      const problem = valuesProblem({ ...VALUES, [name]: "a".repeat(31) });
      expect(problem).toContain(`${name}: shorter than 32 characters`);
      expect(problem).not.toContain("aaaa");
      expect(valuesProblem({ ...VALUES, [name]: "a".repeat(32) })).toBeNull();
    },
  );
});

describe("env:push dev", () => {
  beforeEach(() => {
    world.env = {};
  });

  it("sets Infisical's values on the development deployment", async () => {
    expect(await pushDev(world.context({ dev: true, yes: true }).context)).toBe(true);

    expect(world.changes()).toEqual(["convex env set --force"]);
    expect(world.variables.get("BETTER_AUTH_SECRET")).toBe(VALUES.BETTER_AUTH_SECRET);
    expectNoSecret();
  });

  it("changes nothing when a folder does not answer", async () => {
    world.failAt = "--path=/auth";

    await expect(pushDev(world.context({ dev: true, yes: true }).context)).rejects.toThrow("/auth");
    expect(world.changes()).toEqual([]);
  });

  it("counts a folder that Infisical does not have as empty", async () => {
    world.missingFolders.add("/deploy");

    expect(await pushDev(world.context({ dev: true, yes: true }).context)).toBe(true);
    expect(world.variables.get("BETTER_AUTH_SECRET")).toBe(VALUES.BETTER_AUTH_SECRET);
    expect(world.calls.filter(({ command }) => command.includes("--path=/deploy"))).toHaveLength(1);
  });

  it("removes a retired variable from the development deployment", async () => {
    world.variables.set("SIGNUP_ALLOWED_EMAILS", "leftover@example.com");

    expect(await pushDev(world.context({ dev: true, yes: true }).context)).toBe(true);

    expect(world.variables.has("SIGNUP_ALLOWED_EMAILS")).toBe(false);
    expect(printed()).not.toContain("leftover@example.com");
    expect(world.output.filter((line) => line.includes("not carried over"))).toHaveLength(1);
    expect(printed()).toContain("npx convex run accessRules:invite");
    expect(printed()).not.toContain("--prod");
  });
});

describe("env:push prod", () => {
  beforeEach(() => {
    world.env = {};
  });

  it("fills the GitHub environment and leaves Convex alone", async () => {
    world.github.secret.set("CLOUD_ADMIN_USER_IDS", "someone");
    world.github.secret.set("CLOUD_SIGNUP_ALLOWED_EMAILS", "leftover@example.com");
    world.github.secret.set("OPS_API_SECRET", "kept");
    world.github.secret.set("BETTER_AUTH_SECRET", "kept");

    expect(await pushProd(world.context({ yes: true }).context)).toBe(true);

    expect(world.github.secret.get("CLOUD_BETTER_AUTH_SECRET")).toBe(VALUES.BETTER_AUTH_SECRET);
    expect(world.github.secret.get("CONVEX_DEPLOY_KEY")).toBe(KEY);
    expect(world.github.secret.has("CLOUD_ADMIN_USER_IDS")).toBe(false);
    expect(world.github.secret.has("CLOUD_SIGNUP_ALLOWED_EMAILS")).toBe(false);
    expect(world.github.secret.get("OPS_API_SECRET")).toBe("kept");
    expect(world.github.secret.get("BETTER_AUTH_SECRET")).toBe("kept");
    expect(Object.fromEntries(world.github.variable)).toEqual({
      CLOUD_SERVER_NAME: "Kaipu Cloud",
      CLOUD_SIGNUP_MODE: "allowlist",
      ...ADDRESSES,
    });
    expect(world.changes()).toEqual([]);
    expect(printed()).not.toContain("leftover@example.com");
    expect(commands()).not.toContain("leftover@example.com");
    expect(world.output.filter((line) => line.includes("not carried over"))).toHaveLength(1);
    expect(printed()).toContain("SIGNUP_ALLOWED_EMAILS was removed");
    expect(printed()).toContain("npx convex run --prod accessRules:invite");
    expectNoSecret();
  });

  it("changes nothing on a dry run or without a deploy key", async () => {
    await pushProd(world.context({ dryRun: true }).context);
    world.infisical.set("prod/cloud", { ...VALUES });
    await expect(pushProd(world.context({ yes: true }).context)).rejects.toThrow(
      "CONVEX_DEPLOY_KEY",
    );

    expect(world.github.secret.size + world.github.variable.size).toBe(0);
  });
});
