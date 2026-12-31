import { copyFile, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { dismissOnboarding, RECORDING_ASSET_ID, RECORDING_ID } from "../e2e/helpers/launch";
import { startScenario } from "./helpers";

/**
 * The whole feature as a person meets it: download the real engine and model (~690 MB) from
 * Settings, then transcribe a recording from its page. KAIPU_VERIFY_SPEECH_FILE is an .mp4 with
 * speech and KAIPU_VERIFY_SPEECH_TEXT a phrase its transcript must contain.
 */
const speech = process.env.KAIPU_VERIFY_SPEECH_FILE;
const phrase = process.env.KAIPU_VERIFY_SPEECH_TEXT;

test("transcription: install the engine and the model, then transcribe", async () => {
  test.skip(
    !speech || !phrase,
    "KAIPU_VERIFY_SPEECH_FILE and KAIPU_VERIFY_SPEECH_TEXT are both needed",
  );
  test.setTimeout(900_000);
  const s = await startScenario("transcription", {
    seedVault: async (vaultDir) => {
      await mkdir(path.join(vaultDir, ".kaipu"), { recursive: true });
      await copyFile(speech!, path.join(vaultDir, `${RECORDING_ID}.mp4`));
      await writeFile(
        path.join(vaultDir, ".kaipu", `${RECORDING_ID}.json`),
        JSON.stringify({
          sidecarVersion: 2,
          assetId: RECORDING_ASSET_ID,
          title: "Spoken sample",
          durationSeconds: 10,
          createdAt: 1_700_000_000_000,
        }),
      );
    },
  });
  try {
    await dismissOnboarding(s.page);
    await s.page.evaluate(() => (location.hash = "#/settings/transcription"));
    const download = s.page.getByRole("button", { name: /^Download/ }).first();
    await expect(download).toBeVisible();
    await s.shot("not-installed");
    await download.click();
    await expect(s.page.getByRole("button", { name: "Cancel" })).toBeVisible();
    await s.shot("downloading");
    await expect(s.page.getByText("Installed", { exact: true })).toBeVisible({ timeout: 800_000 });
    await s.shot("installed");

    await s.page.evaluate((id) => (location.hash = `#/library/${id}`), RECORDING_ASSET_ID);
    await s.page.getByRole("tab", { name: "Transcript" }).click();
    await s.page.getByRole("button", { name: "Transcribe now" }).click();
    await expect(s.page.getByRole("tabpanel")).toContainText(phrase!, { timeout: 120_000 });
    await s.shot("transcript");
  } finally {
    await s.finish();
  }
});
