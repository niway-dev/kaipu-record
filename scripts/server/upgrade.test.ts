import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";

import { runInit } from "./init";
import { FakeWorld, FIRST_RUN } from "./lib/fakes";
import { runUpgrade } from "./upgrade";

let world: FakeWorld;
let fetchSpy: ReturnType<typeof spyOn>;

beforeEach(async () => {
  world = new FakeWorld();
  fetchSpy = spyOn(globalThis, "fetch").mockImplementation(world.fetch as typeof fetch);
  await runInit(world.context({}, FIRST_RUN).context);
  world.output.length = 0;
  world.calls.length = 0;
  world.head = "b".repeat(40);
});

afterEach(() => {
  fetchSpy.mockRestore();
  world.remove();
});

const lines = () => world.calls.map((call) => call.command.join(" "));

describe("server:upgrade", () => {
  it("shows the target, deploys the backend then the web app, and checks", async () => {
    expect(await runUpgrade(world.context().context)).toBe(true);

    expect(world.output[0]).toContain("Target: the production deployment of my-kaipu");
    expect(world.changes()).toEqual([
      "convex deploy --yes --codegen disable",
      "static-hosting upload --prod",
      "convex env set KAIPU_DEPLOYED_COMMIT --prod",
    ]);
    expect(world.variables.get("KAIPU_DEPLOYED_COMMIT")).toBe(world.head);
    expect(world.output.join("\n")).toContain("Server: aaaaaaaaa. This checkout: bbbbbbbbb.");
    expect(lines().indexOf("bun run build --filter=@kaipu/cloud")).toBeLessThan(
      lines().indexOf("convex deploy --yes --codegen disable"),
    );
  });

  it("moves old invitations once the new backend runs, before noting the commit", async () => {
    expect(await runUpgrade(world.context().context)).toBe(true);

    const move = lines().indexOf("convex run --prod accessRules:moveInvitations");
    expect(move).toBeGreaterThan(lines().indexOf("convex deploy --yes --codegen disable"));
    expect(move).toBeLessThan(lines().indexOf("convex env set KAIPU_DEPLOYED_COMMIT --prod"));
  });

  it("changes nothing when the web app does not build", async () => {
    world.failAt = "bun run build";

    await expect(runUpgrade(world.context().context)).rejects.toThrow("Building the web app");

    expect(world.changes()).toEqual([]);
  });

  it("needs --force to deploy over a commit this checkout does not contain", async () => {
    world.ancestors.clear();

    await expect(runUpgrade(world.context().context)).rejects.toThrow("does not contain");
    expect(world.changes()).toEqual([]);

    expect(await runUpgrade(world.context({ force: true }).context)).toBe(true);
    expect(world.variables.get("KAIPU_DEPLOYED_COMMIT")).toBe(world.head);
  });

  it("needs --force outside git, and then forgets the commit it cannot know", async () => {
    world.git = false;

    await expect(runUpgrade(world.context().context)).rejects.toThrow("not a git checkout");
    expect(world.changes()).toEqual([]);

    // The version check cannot pass where there is no commit to compare with.
    expect(await runUpgrade(world.context({ force: true }).context)).toBe(false);
    expect(world.deployed).toBe(true);
    expect(world.variables.has("KAIPU_DEPLOYED_COMMIT")).toBe(false);
  });

  it("refuses --dev when the linked deployment is a production one", async () => {
    world.linkProject("prod:happy-otter-123");

    await expect(runUpgrade(world.context({ dev: true }).context)).rejects.toThrow(
      "not a development deployment",
    );
    expect(world.changes()).toEqual([]);
  });

  it("refuses local changes, and deploys them with --force", async () => {
    world.dirty = true;

    await expect(runUpgrade(world.context().context)).rejects.toThrow("--force");
    expect(world.changes()).toEqual([]);

    expect(await runUpgrade(world.context({ force: true }).context)).toBe(true);
    expect(world.variables.get("KAIPU_DEPLOYED_COMMIT")).toBe(`${world.head}-dirty`);
  });

  it("checks the tools and names the target once", async () => {
    expect(await runUpgrade(world.context().context)).toBe(true);

    expect(world.output.filter((line) => line.startsWith("Target:"))).toHaveLength(1);
    expect(world.calls.filter((call) => call.command.join(" ") === "node --version")).toHaveLength(
      1,
    );
  });

  it("removes a retired variable, says so, and never prints its value", async () => {
    world.variables.set("SIGNUP_ALLOWED_EMAILS", "leftover@example.com");

    expect(await runUpgrade(world.context().context)).toBe(true);

    expect(world.variables.has("SIGNUP_ALLOWED_EMAILS")).toBe(false);
    expect(world.changes().some((line) => line.includes("env remove SIGNUP_ALLOWED_EMAILS"))).toBe(
      true,
    );
    const screen = world.output.join("\n");
    expect(world.output.filter((line) => line.includes("not carried over"))).toHaveLength(1);
    expect(screen).toContain("SIGNUP_ALLOWED_EMAILS was removed");
    expect(screen).toContain("npx convex run --prod accessRules:invite");
    expect(screen).not.toContain("leftover@example.com");
    const remove = lines().findIndex((line) => line.includes("env remove SIGNUP_ALLOWED_EMAILS"));
    const backend = lines().findIndex((line) => line === "convex deploy --yes --codegen disable");
    expect(remove).toBeGreaterThan(backend);
  });

  it("keeps a retired variable when the backend deploy fails", async () => {
    world.variables.set("SIGNUP_ALLOWED_EMAILS", "leftover@example.com");
    world.failAt = "convex deploy";

    await expect(runUpgrade(world.context().context)).rejects.toThrow("Deploying the backend");
    expect(world.variables.get("SIGNUP_ALLOWED_EMAILS")).toBe("leftover@example.com");
    expect(world.output.join("\n")).not.toContain("not carried over");
  });

  it("refuses a deployment that has no server yet", async () => {
    world.variables.clear();

    await expect(runUpgrade(world.context().context)).rejects.toThrow("server:init");
    expect(world.changes()).toEqual([]);
  });

  it("asks for server:init when no project is linked", async () => {
    world.unlinkProject();

    await expect(runUpgrade(world.context().context)).rejects.toThrow("server:init");
  });

  it("changes nothing with --dry-run", async () => {
    expect(await runUpgrade(world.context({ dryRun: true }).context)).toBe(true);

    expect(world.changes()).toEqual([]);
    expect(world.output.join("\n")).toContain("Nothing was changed.");
  });
});
