import { test, expect } from "@playwright/test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dismissOnboarding } from "../e2e/helpers/launch";
import { startScenario, type Scenario } from "./helpers";

// The ops panel's switches in the real app (features/ops-panel), against a stub of
// `GET /api/v1/flags` that this file starts on the port the build points at. The visible effect is
// Settings → Workspaces: "Cloud folder features" exists only with `synced-workspaces` on.
// From apps/kaipu-record, on the Mac mini:
//   MAIN_VITE_SERVER_URL=http://127.0.0.1:3987 MAIN_VITE_WEB_URL=http://127.0.0.1:3988 \
//     ./node_modules/.bin/electron-vite build
//   bun run proof:run ops-flags.verify
const PORT = 3987;

type Answer = { available: boolean; flags: Record<string, string> };

/** `null` accepts the request and never answers. */
async function serveFlags(answer: Answer | null): Promise<() => Promise<void>> {
  const server = createServer((request, response) => {
    if (request.url !== "/api/v1/flags") return void response.writeHead(404).end();
    if (!answer) return;
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify({ data: answer, error: null }));
  });
  await new Promise<void>((resolve) => server.listen(PORT, "127.0.0.1", resolve));
  expect((server.address() as AddressInfo).port).toBe(PORT);
  return () =>
    new Promise((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
}

let home: string;
let vault: string;
test.beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), "kaipu-ops-flags-home-"));
  vault = join(home, "Library/CloudStorage/GoogleDrive-demo@example.com/My Drive/Assets");
  await mkdir(join(vault, ".kaipu/workspace"), { recursive: true });
  await writeFile(
    join(vault, ".kaipu/workspace/identity.json"),
    JSON.stringify({
      version: 1,
      id: "0192f0c4-0000-7000-8000-000000000001",
      name: "Demo workspace",
      color: "rose",
      createdAt: 0,
    }),
  );
});
test.afterAll(() => rm(home, { recursive: true, force: true }));

const launch = (name: string, saved?: Record<string, string>): Promise<Scenario> =>
  startScenario(`ops-flags-${name}`, {
    env: { HOME: home },
    seedUserData: async (userData) => {
      await writeFile(
        join(userData, "preferences.json"),
        JSON.stringify({ vaultDirectory: vault }),
      );
      if (saved) await writeFile(join(userData, "ops-flags.json"), JSON.stringify(saved));
    },
  });

/** Settings → Workspaces, with the flag's effect asserted and shot. */
async function expectSyncedWorkspaces(s: Scenario, on: boolean): Promise<void> {
  await dismissOnboarding(s.page);
  await s.page.evaluate(() => (location.hash = "#/settings/workspaces"));
  await expect(s.page.getByText("Demo workspace").first()).toBeVisible();
  await expect(cloudSwitch(s)).toHaveCount(on ? 1 : 0);
  await s.shot("workspaces");
}

const savedFlags = async (s: Scenario): Promise<unknown> => {
  const userData = await s.app.evaluate(({ app }) => app.getPath("userData"));
  return JSON.parse(await readFile(join(userData, "ops-flags.json"), "utf8"));
};

const cloudSwitch = (s: Scenario) => s.page.getByRole("switch", { name: /Cloud folder features/ });

test("on reaches every window and is saved, unknown flags dropped", async () => {
  const stop = await serveFlags({
    available: true,
    flags: { "synced-workspaces": "on", "workspace-directory": "off", "from-the-future": "on" },
  });
  const s = await launch("on");
  try {
    await expectSyncedWorkspaces(s, true);
    const decided = { "synced-workspaces": "on", "workspace-directory": "off" };
    expect(await savedFlags(s)).toEqual(decided);

    await expect.poll(() => s.app.windows().length).toBeGreaterThan(1);
    for (const window of s.app.windows()) {
      const flags = await window.evaluate(
        () =>
          (globalThis as unknown as { electronAPI: { opsFlags: unknown } }).electronAPI.opsFlags,
      );
      expect(flags, window.url()).toEqual(decided);
    }
    console.log(`[verify] ops-flags: ${s.app.windows().length} windows agree`);
  } finally {
    await s.finish();
    await stop();
  }
});

test("off hides the feature, whatever was saved", async () => {
  const stop = await serveFlags({ available: true, flags: { "synced-workspaces": "off" } });
  const s = await launch("off", { "synced-workspaces": "on" });
  try {
    await expectSyncedWorkspaces(s, false);
    expect(await savedFlags(s)).toEqual({ "synced-workspaces": "off" });
  } finally {
    await s.finish();
    await stop();
  }
});

test("offline keeps the last saved answer", async () => {
  const s = await launch("offline", { "synced-workspaces": "on" });
  try {
    await expectSyncedWorkspaces(s, true);
  } finally {
    await s.finish();
  }
});

test("an undecided flag forgets the saved answer", async () => {
  const stop = await serveFlags({ available: true, flags: {} });
  const s = await launch("undecided", { "synced-workspaces": "on" });
  try {
    await expectSyncedWorkspaces(s, false);
    expect(await savedFlags(s)).toEqual({});
  } finally {
    await s.finish();
    await stop();
  }
});

test("an API that never answers does not hold the launch", async () => {
  const stop = await serveFlags(null);
  const s = await launch("slow", { "synced-workspaces": "on" });
  try {
    await expectSyncedWorkspaces(s, true);
  } finally {
    await s.finish();
    await stop();
  }
});
