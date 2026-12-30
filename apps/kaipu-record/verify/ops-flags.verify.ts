import { test, expect } from "@playwright/test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dismissOnboarding, launchApp } from "../e2e/helpers/launch";
import { seedServerData, serverDataPath } from "../e2e/helpers/server-data";
import { startScenario, type Scenario } from "./helpers";

// The ops panel's switches in the real app (features/ops-panel), against a stub of
// `GET /api/v1/flags` that this file starts on the port the build points at. The visible effect is
// Settings → Workspaces: "Cloud folder features" exists only with `synced-workspaces` on.
// From apps/kaipu-record, on the Mac mini:
//   MAIN_VITE_SERVER_URL=http://127.0.0.1:3987 MAIN_VITE_WEB_URL=http://127.0.0.1:3988 \
//     ./node_modules/.bin/electron-vite build
//   bun run proof:run ops-flags.verify
const PORT = 3987;
const SERVER_URL = `http://127.0.0.1:${PORT}`;

type Answer = { available: boolean; flags: Record<string, string> };

/** The person "Manage people" added: the stub turns the flag on only for this session. */
const ANA = { token: "ana-token", userId: "ana", email: "ana@example.com", name: "Ana" };

/** Encrypt the session with the app's own safeStorage, in a throwaway launch. */
async function encryptedSession(): Promise<Buffer> {
  const { app, teardown } = await launchApp();
  try {
    const base64 = await app.evaluate(
      ({ safeStorage }, json) => safeStorage.encryptString(json).toString("base64"),
      JSON.stringify(ANA),
    );
    return Buffer.from(base64, "base64");
  } finally {
    await teardown();
  }
}

/** Answers as the API does for a Targeted flag: `on` for Ana's session, undecided for the rest. */
async function serveTargeted(): Promise<() => Promise<void>> {
  return serve((request, response) => {
    const isAna = request.headers.authorization === `Bearer ${ANA.token}`;
    const flags = isAna ? { "synced-workspaces": "on" } : {};
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify({ data: { available: true, flags }, error: null }));
  });
}

/** `null` accepts the request and never answers. */
async function serveFlags(answer: Answer | null): Promise<() => Promise<void>> {
  return serve((_request, response) => {
    if (!answer) return;
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify({ data: answer, error: null }));
  });
}

async function serve(
  respond: (request: IncomingMessage, response: ServerResponse) => void,
): Promise<() => Promise<void>> {
  const server = createServer((request, response) => {
    // Every other route is missing, so a session check fails and the stored session stays.
    if (request.url !== "/api/v1/flags") return void response.writeHead(404).end();
    respond(request, response);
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

/** `saved` is what an earlier launch left behind, under the account of `session` when there is one. */
const launch = (
  name: string,
  saved?: Record<string, string>,
  session?: Buffer,
): Promise<Scenario> =>
  startScenario(`ops-flags-${name}`, {
    env: { HOME: home },
    seedUserData: async (userData) => {
      await writeFile(
        join(userData, "preferences.json"),
        JSON.stringify({ vaultDirectory: vault }),
      );
      const serverData = await seedServerData(userData, SERVER_URL);
      if (saved)
        await writeFile(
          join(serverData, "ops-flags.json"),
          JSON.stringify({ userId: session ? ANA.userId : null, flags: saved }),
        );
      if (session) await writeFile(join(serverData, "auth.enc"), session);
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

/** The answer this launch saves behind the scenes, for the next one. */
async function expectSaved(s: Scenario, userId: string | null, flags: unknown): Promise<void> {
  const userData = await s.app.evaluate(({ app }) => app.getPath("userData"));
  const file = join(serverDataPath(userData, SERVER_URL), "ops-flags.json");
  await expect
    .poll(async () => JSON.parse(await readFile(file, "utf8")))
    .toEqual({ userId, flags });
}

const cloudSwitch = (s: Scenario) => s.page.getByRole("switch", { name: /Cloud folder features/ });

test("a saved on reaches every window, while the new answer is saved for the next launch", async () => {
  const stop = await serveFlags({
    available: true,
    flags: { "synced-workspaces": "off", "from-the-future": "on" },
  });
  const decided = { "synced-workspaces": "on", "workspace-directory": "off" };
  const s = await launch("on", decided);
  try {
    await expectSyncedWorkspaces(s, true);
    await expectSaved(s, null, { "synced-workspaces": "off" });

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

test("a saved off hides the feature", async () => {
  const stop = await serveFlags({ available: true, flags: { "synced-workspaces": "on" } });
  const s = await launch("off", { "synced-workspaces": "off" });
  try {
    await expectSyncedWorkspaces(s, false);
    await expectSaved(s, null, { "synced-workspaces": "on" });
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

test("an undecided flag forgets the saved answer for the next launch", async () => {
  const stop = await serveFlags({ available: true, flags: {} });
  const s = await launch("undecided", { "synced-workspaces": "on" });
  try {
    await expectSaved(s, null, {});
  } finally {
    await s.finish();
    await stop();
  }
});

test("an API that never answers does not hold the launch", async () => {
  const time = async (name: string): Promise<number> => {
    const started = Date.now();
    const s = await launch(name, { "synced-workspaces": "on" });
    const elapsed = Date.now() - started;
    await expectSyncedWorkspaces(s, true);
    await s.finish();
    return elapsed;
  };
  // Alternated, so a slow moment of the machine does not land on one side only.
  const offline: number[] = [];
  const silent: number[] = [];
  for (const round of [1, 2, 3]) {
    offline.push(await time(`speed-offline-${round}`));
    const stop = await serveFlags(null);
    try {
      silent.push(await time(`speed-silent-${round}`));
    } finally {
      await stop();
    }
  }
  console.log(`[verify] ops-flags: window after ms, offline ${offline} / silent API ${silent}`);
  expect(Math.min(...silent)).toBeLessThan(Math.min(...offline) + 750);
});

test("a flag for chosen people is on for them and not for a signed-out app", async () => {
  const session = await encryptedSession();
  const stop = await serveTargeted();
  try {
    const first = await launch("person-first", undefined, session);
    try {
      await expectSyncedWorkspaces(first, false);
      await expectSaved(first, ANA.userId, { "synced-workspaces": "on" });
    } finally {
      await first.finish();
    }
    const chosen = await launch("person-chosen", { "synced-workspaces": "on" }, session);
    try {
      await expectSyncedWorkspaces(chosen, true);
    } finally {
      await chosen.finish();
    }
    const signedOut = await launch("person-signed-out");
    try {
      await expectSyncedWorkspaces(signedOut, false);
      await expectSaved(signedOut, null, {});
    } finally {
      await signedOut.finish();
    }
  } finally {
    await stop();
  }
});
