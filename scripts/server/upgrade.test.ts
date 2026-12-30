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
  });

  it("refuses local changes, and deploys them with --force", async () => {
    world.dirty = true;

    await expect(runUpgrade(world.context().context)).rejects.toThrow("--force");
    expect(world.changes()).toEqual([]);

    expect(await runUpgrade(world.context({ force: true }).context)).toBe(true);
    expect(world.variables.get("KAIPU_DEPLOYED_COMMIT")).toBe(`${world.head}-dirty`);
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
