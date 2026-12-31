import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";

import { runInit } from "./init";
import { FakeWorld, FIRST_RUN, GOOD_SECRET } from "./lib/fakes";
import { runStatus } from "./status";

let world: FakeWorld;
let fetchSpy: ReturnType<typeof spyOn>;

beforeEach(async () => {
  world = new FakeWorld();
  fetchSpy = spyOn(globalThis, "fetch").mockImplementation(world.fetch as typeof fetch);
  await runInit(world.context({}, FIRST_RUN).context);
  world.output.length = 0;
  world.calls.length = 0;
});

afterEach(() => {
  fetchSpy.mockRestore();
  world.remove();
});

const screen = () => world.output.join("\n");

describe("server:status", () => {
  it("passes every check on a working server and changes nothing", async () => {
    expect(await runStatus(world.context().context)).toBe(true);

    expect(screen()).not.toContain("✖");
    expect(screen().match(/✔/g)).toHaveLength(7);
    expect(world.changes()).toEqual([]);
    expect(screen()).not.toContain(GOOD_SECRET);
  });

  it("fails with a wrong R2 key and does not show it", async () => {
    world.variables.set("R2_ACCESS_KEY_ID", "wrong-access-key-id");

    expect(await runStatus(world.context().context)).toBe(false);

    expect(screen()).toContain("✖ R2 upload, read and delete: R2 refused the keys");
    expect(screen()).not.toContain("wrong-access-key-id");
    expect(screen()).not.toContain(GOOD_SECRET);
  });

  it("names the variables that are missing", async () => {
    world.variables.delete("BETTER_AUTH_SECRET");
    world.variables.set("GOOGLE_CLIENT_ID", "client-id");

    expect(await runStatus(world.context().context)).toBe(false);

    expect(screen()).toContain("missing BETTER_AUTH_SECRET, GOOGLE_CLIENT_SECRET");
  });

  it("fails when the server does not answer", async () => {
    world.deployed = false;

    expect(await runStatus(world.context().context)).toBe(false);

    expect(screen()).toContain("✖ Discovery document");
    expect(screen()).toContain("✖ API health");
    expect(screen()).toContain("✖ Web app");
  });

  it("fails when the server runs another commit than this checkout", async () => {
    world.head = "b".repeat(40);

    expect(await runStatus(world.context().context)).toBe(false);

    expect(screen()).toContain("✖ Deployed version: the server runs aaaaaaaaa");
  });

  it("does not count a server with local changes as this clean checkout", async () => {
    world.variables.set("KAIPU_DEPLOYED_COMMIT", `${world.head}-dirty`);

    expect(await runStatus(world.context().context)).toBe(false);

    expect(screen()).toContain("deployed with local changes");
  });

  it("does not count two sets of local changes on one commit as the same version", async () => {
    world.dirty = true;
    world.variables.set("KAIPU_DEPLOYED_COMMIT", `${world.head}-dirty`);

    expect(await runStatus(world.context().context)).toBe(false);

    expect(screen()).toContain("✖ Deployed version");
    expect(screen()).toContain("cannot be compared");
  });

  it("does not count a clean server as this checkout with local changes", async () => {
    world.dirty = true;

    expect(await runStatus(world.context().context)).toBe(false);

    expect(screen()).toContain("local changes that the server does not have");
  });

  it("refuses to check while a deploy key points elsewhere", async () => {
    world.env.CONVEX_DEPLOY_KEY = "prod:other-deployment-1|key";

    await expect(runStatus(world.context().context)).rejects.toThrow("CONVEX_DEPLOY_KEY");
    expect(world.output).toEqual([]);
  });

  it("stops at the first check when the deployment does not answer", async () => {
    world.failAt = "--inline-query";

    expect(await runStatus(world.context().context)).toBe(false);

    expect(screen()).toContain("✖ Deployment reachable");
    expect(screen()).not.toContain("Required variables");
  });
});

describe("server:status with a website in front of the server", () => {
  beforeEach(() => {
    world.variables.set("SITE_URL", "https://website.example");
  });

  it("passes while the website is down, and says so", async () => {
    world.website = { host: "website.example", up: false };

    expect(await runStatus(world.context().context)).toBe(true);

    expect(screen()).not.toContain("✖");
    expect(screen().match(/✔/g)).toHaveLength(7);
    expect(screen()).toContain(
      "ℹ Public address, not part of the result: https://website.example/.well-known/kaipu.json answered 503.",
    );
    expect(screen()).not.toContain("The server at https://website.example");
  });

  it("fails when the deployment serves no web app, whatever the website answers", async () => {
    world.website = { host: "website.example", up: true };
    world.uploaded = false;

    expect(await runStatus(world.context().context)).toBe(false);

    expect(screen()).toContain(
      "✖ Web app: https://happy-otter-123.convex.site/ does not serve the web app (404).",
    );
    expect(screen()).toContain("ℹ Public address: https://website.example answers");
  });
});
