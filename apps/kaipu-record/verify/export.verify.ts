import { test, expect } from "@playwright/test";
import { openEditor } from "../e2e/helpers/launch";
import { startScenario } from "./helpers";

// Export flow: editor -> export sheet -> "Your export is ready" card (NIW2-586). Runs on Linux too,
// with the software encoders.
test("export: editor to the Your export is ready card", async () => {
  const s = await startScenario("export");
  try {
    await openEditor(s.page);
    await expect
      .poll(() => s.page.evaluate(() => document.querySelector("video")?.videoWidth ?? 0), {
        timeout: 15_000,
      })
      .toBeGreaterThan(0);
    await s.shot("editor");
    await s.page.getByRole("button", { name: "Export" }).click();
    await s.shot("export-sheet");
    await s.page
      .getByRole("alertdialog")
      .getByRole("button", { name: /^Export( |$)/ })
      .click();
    const ready = s.page.getByRole("region", { name: "Your export is ready" });
    await expect(ready).toBeVisible({ timeout: 90_000 });
    await expect(ready.getByRole("button", { name: /in your Library$/ })).toBeVisible();
    // The card slides in: wait for its animations to finish, not for a guessed delay.
    await ready.evaluate((card) =>
      Promise.all(card.getAnimations({ subtree: true }).map((animation) => animation.finished)),
    );
    await s.shot("ready-to-share");
  } finally {
    await s.finish();
  }
});
