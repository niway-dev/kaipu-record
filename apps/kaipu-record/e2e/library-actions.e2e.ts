import { test, expect } from "@playwright/test";
import { access, readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { launchApp, dismissOnboarding, RECORDING_ASSET_ID, RECORDING_ID } from "./helpers/launch";

// Path to a recording's on-disk metadata sidecar. A rename moves the item to a stem derived
// from the title (NIW2-560) and writes the title into that sidecar, so it is the deterministic
// boundary for the rename assertion (vs. the optimistic in-memory list update, which can pass
// even if persistence failed).
function sidecarPath(vaultDir: string, id: string): string {
  return path.join(vaultDir, ".kaipu", `${id}.json`);
}

test("rename persists the new title and renames the file to match", async () => {
  const { page, vaultDir, teardown } = await launchApp();
  try {
    // Onboarding's full-window modal intercepts pointer events, so it must go before any click.
    await dismissOnboarding(page);
    await page.evaluate((assetId) => {
      location.hash = `#/library/${assetId}`;
    }, RECORDING_ASSET_ID);

    // The seeded title proves the detail page rendered before we start editing.
    await expect(page.getByRole("heading", { name: "E2E Sample" })).toBeVisible();

    // RecordingTitle exposes an inline pencil button (title="Rename") that swaps the heading
    // for an autoFocus <input>. Commit with Enter (the component's onKeyDown handler).
    await page.getByRole("button", { name: "Rename" }).click();
    const input = page.locator("input:focus");
    await input.fill("Renamed Clip");
    await input.press("Enter");

    // DOM reflects the new title (optimistic local update).
    await expect(page.getByRole("heading", { name: "Renamed Clip" })).toBeVisible();

    // Deterministic boundary: the sidecar on disk actually carries the new title. Poll because
    // the renameLocalRecording IPC writes the file asynchronously after the Enter keypress.
    await expect
      .poll(async () => {
        const raw = await readFile(sidecarPath(vaultDir, "Renamed Clip"), "utf-8").catch(
          () => "{}",
        );
        return JSON.parse(raw).title as string | undefined;
      })
      .toBe("Renamed Clip");
    // The media file followed the title, and the old name is gone.
    const files = await readdir(vaultDir);
    expect(files).toContain("Renamed Clip.mp4");
    expect(files).not.toContain(`${RECORDING_ID}.mp4`);
    // The detail page keeps working under the new id (it is keyed by assetId).
    await expect(page.getByRole("heading", { name: "Renamed Clip" })).toBeVisible();
  } finally {
    await teardown();
  }
});

test("delete removes the vault file and navigates back to the list", async () => {
  const { page, vaultDir, teardown } = await launchApp();
  try {
    await dismissOnboarding(page);
    await page.evaluate((assetId) => {
      location.hash = `#/library/${assetId}`;
    }, RECORDING_ASSET_ID);

    // Delete lives in the item page's "More actions" (•••) menu (NIW2-669), as "Delete…". It
    // opens the in-renderer confirm dialog (no native dialog).
    await page.getByRole("button", { name: "More actions" }).click();
    await page.getByRole("menuitem", { name: "Delete…" }).click();

    // "Delete now" leaves the Trash out and asks a second time, in the same alertdialog.
    const dialog = page.getByRole("alertdialog");
    await dialog.getByRole("button", { name: "Delete now" }).click();
    await expect(dialog).toContainText("Delete permanently?");
    await dialog.getByRole("button", { name: "Delete now" }).click();

    // doDelete() navigates back to the list after removing the file.
    await expect.poll(() => page.evaluate(() => location.hash)).toMatch(/#\/library$/);

    // Deterministic boundary: the real .mp4 is gone from the vault (access rejects on ENOENT).
    await expect
      .poll(() =>
        access(path.join(vaultDir, `${RECORDING_ID}.mp4`)).then(
          () => true,
          () => false,
        ),
      )
      .toBe(false);
  } finally {
    await teardown();
  }
});

test("reveal asks the OS shell to show the recording's file", async () => {
  const { app, page, vaultDir, teardown } = await launchApp();
  try {
    // shell.showItemInFolder is a native OS effect with no renderer/vault signal, so stub it in
    // MAIN before clicking. The handler reads shell.showItemInFolder off the module at call time
    // (index.ts), so a pre-click property patch takes effect when Reveal fires.
    await app.evaluate(({ shell }) => {
      (globalThis as unknown as { __revealed: string[] }).__revealed = [];
      shell.showItemInFolder = (p: string) => {
        (globalThis as unknown as { __revealed: string[] }).__revealed.push(p);
      };
    });

    await dismissOnboarding(page);
    await page.evaluate((assetId) => {
      location.hash = `#/library/${assetId}`;
    }, RECORDING_ASSET_ID);

    await page.getByRole("button", { name: "Reveal" }).click();

    // Assert at the IPC boundary: the handler resolved the seeded file's path and passed it to
    // the shell stub. Poll because reveal() → revealLocalRecording is an async round-trip.
    await expect
      .poll(() =>
        app.evaluate(() => (globalThis as unknown as { __revealed: string[] }).__revealed),
      )
      .toEqual([path.join(vaultDir, `${RECORDING_ID}.mp4`)]);
  } finally {
    await teardown();
  }
});
