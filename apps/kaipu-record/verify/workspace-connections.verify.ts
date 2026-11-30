import { test, expect } from "@playwright/test";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dismissOnboarding, launchApp } from "../e2e/helpers/launch";

// Real Electron UI, isolated path-rule fixture. Does not claim a provider client is syncing it.
test("cloud folder switch hides provider labels until explicitly enabled", async () => {
  const home = await mkdtemp(join(tmpdir(), "kaipu-connection-home-"));
  const vault = join(home, "Library/CloudStorage/GoogleDrive-demo@example.com/My Drive/Assets");
  await mkdir(vault, { recursive: true });
  const id = "0192f0c4-0000-7000-8000-000000000001";
  await mkdir(join(vault, ".kaipu/workspace"), { recursive: true });
  await writeFile(
    join(vault, ".kaipu/workspace/identity.json"),
    JSON.stringify({ version: 1, id, name: "Demo workspace", color: "rose", createdAt: 0 }),
  );
  const session = await launchApp({
    onLaunch: (app) => {
      app.process().stderr?.on("data", (data) => console.error(String(data)));
      app.process().stdout?.on("data", (data) => console.log(String(data)));
    },
    env: { HOME: home, KAIPU_FLAG_OVERRIDES: JSON.stringify({ "synced-workspaces": true }) },
    seedUserData: async (userData) => {
      await writeFile(
        join(userData, "preferences.json"),
        JSON.stringify({ vaultDirectory: vault }),
      );
    },
  });
  try {
    await dismissOnboarding(session.page);
    await session.page.evaluate(() => {
      location.hash = "#/settings/workspaces";
    });
    const toggle = session.page.getByRole("switch", { name: /Cloud folder features/ });
    await expect(toggle).not.toBeChecked();
    const output = join(process.cwd(), "test-results/verify/workspace-connections");
    await mkdir(output, { recursive: true });
    await session.page.screenshot({ path: join(output, "off.png") });
    await toggle.click();
    await expect(toggle).toBeChecked();
    await expect(session.page.getByText(/Synced by Google Drive/)).toBeVisible();
    await session.page.screenshot({ path: join(output, "on.png") });
    await toggle.click();
    await expect(toggle).not.toBeChecked();
    await expect(session.page.getByText(/Synced by Google Drive/)).toHaveCount(0);
  } finally {
    await session.teardown();
    await rm(home, { recursive: true, force: true });
  }
});
