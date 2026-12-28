import { test, expect } from "@playwright/test";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dismissOnboarding } from "../e2e/helpers/launch";
import { startScenario } from "./helpers";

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
  const s = await startScenario("workspace-connections", {
    env: { HOME: home, KAIPU_FLAG_OVERRIDES: JSON.stringify({ "synced-workspaces": true }) },
    seedUserData: async (userData) => {
      await writeFile(
        join(userData, "preferences.json"),
        JSON.stringify({ vaultDirectory: vault }),
      );
    },
  });
  try {
    await dismissOnboarding(s.page);
    await s.page.evaluate(() => {
      location.hash = "#/settings/workspaces";
    });
    const toggle = s.page.getByRole("switch", { name: /Cloud folder features/ });
    await expect(toggle).not.toBeChecked();
    await s.shot("off");
    await toggle.click();
    await expect(toggle).toBeChecked();
    await expect(s.page.getByText(/Synced by Google Drive/)).toBeVisible();
    await s.shot("on");
    await toggle.click();
    await expect(toggle).not.toBeChecked();
    await expect(s.page.getByText(/Synced by Google Drive/)).toHaveCount(0);
  } finally {
    await s.finish();
    await rm(home, { recursive: true, force: true });
  }
});
