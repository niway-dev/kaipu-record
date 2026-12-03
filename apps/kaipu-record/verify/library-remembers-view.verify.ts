import { test, expect } from "@playwright/test";
import { dismissOnboarding } from "../e2e/helpers/launch";
import { startScenario } from "./helpers";

// NIW2-942: search and list layout set in the Library survive opening an item and
// coming back through the detail page's back button.
test("library: search and layout survive opening an item and going back", async () => {
  const s = await startScenario("library-remembers-view");
  try {
    await dismissOnboarding(s.page);
    await s.page.evaluate(() => (location.hash = "#/library"));
    await expect(s.page.getByText("E2E Sample", { exact: true }).first()).toBeVisible();
    await s.shot("library-default");

    const search = s.page.getByPlaceholder("Search recordings…");
    await search.fill("E2E Sample");
    const listToggle = s.page.locator('button[title="List view"]');
    await listToggle.click();
    await expect(listToggle).toHaveAttribute("data-active", "true");
    await s.page.waitForTimeout(300);
    await s.shot("library-filtered-list");

    await s.page.getByText("E2E Sample", { exact: true }).first().click();
    await expect(s.page.getByRole("button", { name: "Edit video" })).toBeVisible();
    await s.shot("detail");

    await s.page.locator("button:has(svg.lucide-arrow-left)").first().click();
    await expect(s.page.getByText("E2E Sample", { exact: true }).first()).toBeVisible();
    // Soft, so the same file run on the base still takes the "after back" shot.
    await expect.soft(search).toHaveValue("E2E Sample");
    await expect.soft(listToggle).toHaveAttribute("data-active", "true");
    await s.page.waitForTimeout(300);
    await s.shot("library-after-back");
  } finally {
    await s.finish();
  }
});
