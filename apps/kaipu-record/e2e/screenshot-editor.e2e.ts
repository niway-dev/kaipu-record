import { test, expect, type ElectronApplication, type Page } from "@playwright/test";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { PDFDocument, PDFName, PDFNumber, PDFRawStream } from "pdf-lib";
import { launchApp, openScreenshotEditor, SCREENSHOT_ID } from "./helpers/launch";

// PNG signature — the first 8 bytes of every valid PNG file.
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

async function pngFiles(dir: string): Promise<string[]> {
  return (await readdir(dir)).filter((f) => f.endsWith(".png"));
}

test("editing a screenshot and saving writes a valid PNG to the vault", async () => {
  const { page, vaultDir, teardown } = await launchApp();
  try {
    // Only the seeded screenshot exists to start with.
    const before = await pngFiles(vaultDir);
    expect(before).toEqual([`${SCREENSHOT_ID}.png`]);

    await openScreenshotEditor(page);

    // Save is disabled until the source image has decoded (imageReady).
    const saveButton = page.getByRole("button", { name: /^Save/ });
    await expect(saveButton).toBeEnabled({ timeout: 15_000 });

    // Opening a screenshot from the library carries its existing vault id, so Save asks
    // whether to overwrite the original or branch a copy. Choose "Save copy" to get an
    // unambiguous new file. Either path runs the canvas→PNG export (compositeScene →
    // <canvas>.toBlob("image/png")) — the reason this flow is headless-testable, unlike the
    // WebCodecs H.264 video export.
    await saveButton.click();
    await page.getByRole("button", { name: "Save copy" }).click();

    // Assert at the deterministic boundary: a new PNG lands in the vault (poll, rather than
    // the transient "Saved" toast).
    await expect
      .poll(async () => (await pngFiles(vaultDir)).length, { timeout: 15_000 })
      .toBe(before.length + 1);

    const [newPng] = (await pngFiles(vaultDir)).filter((f) => !before.includes(f));
    expect(newPng).toBeTruthy();

    // The saved file must be a real, non-empty PNG.
    const bytes = await readFile(path.join(vaultDir, newPng!));
    expect(bytes.length).toBeGreaterThan(0);
    expect(bytes.subarray(0, 8).equals(PNG_MAGIC)).toBe(true);
  } finally {
    await teardown();
  }
});

/** Everything a resize of the toolbar could break, measured in the renderer. */
interface ToolbarLayout {
  /** `data-compact` on the row: "true" once the tools fold into Draw and More (mock B3). */
  compact: string | null;
  /** The toolbar's own scroll width exceeds its box — a control ran past the edge. */
  overflows: boolean;
  /** Pairs of controls whose boxes intersect. */
  overlaps: string[];
  /** Controls whose box pokes outside the toolbar's box. */
  outside: string[];
  /** Greatest vertical distance between control centres — > 0 means a second row. */
  rowSpread: number;
}

/**
 * The toolbar settles a frame after the window does: useCompactEditor re-measures from a
 * ResizeObserver, so a reading taken the instant `innerWidth` matches can still carry the
 * previous width's `data-compact` (seen on CI: "false" with the actions pushed outside at
 * 680px, then "true" and clean a moment later). Poll the reading instead of taking one.
 */
async function expectToolbar(page: Page, expected: ToolbarLayout): Promise<void> {
  await expect.poll(() => measureToolbar(page)).toEqual(expected);
}

/** The capture title field's width: the full row keeps it readable down to 1180px (NIW2-351). */
async function titleFieldWidth(page: Page): Promise<number> {
  return page
    .getByRole("toolbar")
    .getByRole("textbox", { name: "Title" })
    .evaluate((el) => el.getBoundingClientRect().width);
}

/** Below this the title reads as "Scree…": the minimum capture-title-input.module.css keeps. */
const READABLE_TITLE_WIDTH = 160;

async function measureToolbar(page: Page): Promise<ToolbarLayout> {
  return page.evaluate(() => {
    const bar = document.querySelector<HTMLElement>('[role="toolbar"]');
    if (!bar) throw new Error("editor toolbar not found");
    const controls = [...bar.querySelectorAll<HTMLElement>("button")];
    const name = (el: HTMLElement): string =>
      el.getAttribute("aria-label") ?? el.title ?? el.textContent?.trim() ?? "?";
    const rects = controls.map((el) => el.getBoundingClientRect());
    const box = bar.getBoundingClientRect();
    const overlaps: string[] = [];
    for (let i = 0; i < rects.length; i++) {
      for (let j = i + 1; j < rects.length; j++) {
        const a = rects[i]!;
        const b = rects[j]!;
        const apart =
          a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top;
        if (!apart) overlaps.push(`${name(controls[i]!)} × ${name(controls[j]!)}`);
      }
    }
    const outside = controls
      .filter((_, i) => rects[i]!.left < box.left || rects[i]!.right > box.right)
      .map(name);
    const centres = rects.map((r) => r.top + r.height / 2);
    return {
      compact: bar.getAttribute("data-compact"),
      overflows: bar.scrollWidth > bar.clientWidth,
      overlaps,
      outside,
      rowSpread: Math.round(Math.max(...centres) - Math.min(...centres)),
    };
  });
}

/**
 * Resize the editor's own window (`app.browserWindow(page)` — the capture panel is a
 * BrowserWindow too, so "the first window" is not reliably this one). `belowFloor`
 * clears the minimum size first, to reach a width the app itself would refuse; that
 * clears it permanently, so callers must resize in descending width order.
 */
async function resizeWindow(
  app: ElectronApplication,
  page: Page,
  width: number,
  { belowFloor = false } = {},
): Promise<void> {
  const win = await app.browserWindow(page);
  await win.evaluate(
    (w: Electron.BrowserWindow, args: { width: number; belowFloor: boolean }) => {
      if (args.belowFloor) w.setMinimumSize(0, 0);
      const [, height] = w.getContentSize();
      w.setContentSize(args.width, height);
    },
    { width, belowFloor },
  );
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(width);
}

const ONE_CLEAN_ROW = { overflows: false, overlaps: [], outside: [], rowSpread: 0 };

// The compact row (the owner's mock B3, which supersedes NIW2-351's below-floor rule) gives
// the title way to the tools. The image editor's floor is 720 (see above), so 900px is above
// it: the compact row is the normal layout at this width, not a fallback for a small display.
// Only a display whose work area is narrower than the floor clamps it further
// (`fitPresetToDisplay`). Compact row: Save keeps its label, Copy is icon-only, the tools fold
// into Draw and More, and the capture title input is not rendered.
async function expectCompactRow(page: Page): Promise<void> {
  await expectToolbar(page, { ...ONE_CLEAN_ROW, compact: "true" });
  const toolbar = page.getByRole("toolbar");
  const save = toolbar.getByRole("button", { name: "Save", exact: true });
  await expect(save).toBeVisible();
  await expect(save.getByText("Save")).toBeVisible();
  const copy = toolbar.getByRole("button", { name: "Copy", exact: true });
  await expect(copy).toBeVisible();
  await expect(copy.getByText("Copy")).toBeHidden();
  await expect(toolbar.getByRole("button", { name: "Draw", exact: true })).toBeVisible();
  await expect(toolbar.getByRole("button", { name: "More", exact: true })).toBeVisible();
  await expect(toolbar.getByRole("textbox", { name: "Title" })).toHaveCount(0);
}

// A screenshot opens in the image editor, whose window (WINDOW_PRESETS.editorImage in
// shared/window-size.ts) starts at 1440 and has a 720 floor, so 1440 and 1180 are above the
// floor. 1180 is the floor of the other /editor routes (WINDOW_PRESETS.editor), not this one.
// Both widths must hold one clean row, and with room to spare the action labels stay. The
// four viewports share one launch (and one onboarding dismiss) and run in descending order
// because `belowFloor` clears the window's minimum size permanently.
test("the editor toolbar adapts cleanly across 1440px, 1180px, 900px and 680px", async () => {
  const { app, page, teardown } = await launchApp();
  try {
    await openScreenshotEditor(page);

    await test.step("1440px keeps one clean row, labels on, readable title", async () => {
      await resizeWindow(app, page, 1440);
      await expectToolbar(page, { ...ONE_CLEAN_ROW, compact: "false" });
      await expect(page.getByRole("toolbar").getByText("Save", { exact: true })).toBeVisible();
      expect(await titleFieldWidth(page)).toBeGreaterThanOrEqual(READABLE_TITLE_WIDTH);
    });

    await test.step("1180px keeps one clean row, labels on, readable title", async () => {
      await resizeWindow(app, page, 1180);
      await expectToolbar(page, { ...ONE_CLEAN_ROW, compact: "false" });
      await expect(page.getByRole("toolbar").getByText("Save", { exact: true })).toBeVisible();
      expect(await titleFieldWidth(page)).toBeGreaterThanOrEqual(READABLE_TITLE_WIDTH);
    });

    await test.step("900px folds into Draw and More, Save labelled, no title", async () => {
      await resizeWindow(app, page, 900, { belowFloor: true });
      await expectCompactRow(page);
    });

    await test.step("680px below the window floor stays one clean row without overlapping", async () => {
      await resizeWindow(app, page, 680, { belowFloor: true });
      await expectCompactRow(page);
    });
  } finally {
    await teardown();
  }
});

// PDF signature — the first 5 bytes of every PDF file.
const PDF_MAGIC = Buffer.from("%PDF-");

test("exporting a screenshot as PDF writes a one-page PDF to the chosen path", async () => {
  const { app, page, vaultDir, teardown } = await launchApp();
  try {
    // The export goes through a native save dialog, which no test can drive. Replace
    // it in the main process with a stub that "picks" a path inside the temp vault —
    // everything else (SVG → high-DPI canvas raster → pdf-lib → fs.writeFile) is real.
    const target = path.join(vaultDir, "exported.pdf");
    await app.evaluate(({ dialog }, filePath) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath });
    }, target);

    await openScreenshotEditor(page);
    // The CI display is small enough that the editor otherwise opens compact, and PDF lives in More.
    await resizeWindow(app, page, 1440);

    const exportButton = page.getByRole("button", { name: /^PDF/ });
    await expect(exportButton).toBeEnabled({ timeout: 15_000 });
    await exportButton.click();

    // The button flips to "Exported" once the file is on disk.
    await expect(page.getByRole("button", { name: /^Exported/ })).toBeVisible({
      timeout: 30_000,
    });

    const bytes = await readFile(target);
    expect(bytes.subarray(0, 5).equals(PDF_MAGIC)).toBe(true);
    // One page sized to the fixture's 1× pixels in points (320×240, re-opened shots are
    // unframed) — no paper pagination.
    const doc = await PDFDocument.load(bytes);
    expect(doc.getPageCount()).toBe(1);
    expect(doc.getPage(0).getSize()).toEqual({ width: 320, height: 240 });
    // The raster inside is the high-DPI one: 3× the page, which is what makes the page
    // zoomable. (Two image XObjects: the bitmap and its alpha SMask — both at 3×.)
    const imageWidths = doc.context
      .enumerateIndirectObjects()
      .map(([, obj]) => obj)
      .filter((obj): obj is PDFRawStream => obj instanceof PDFRawStream)
      .filter((stream) => stream.dict.get(PDFName.of("Subtype")) === PDFName.of("Image"))
      .map((stream) => (stream.dict.get(PDFName.of("Width")) as PDFNumber).asNumber());
    expect(imageWidths.length).toBeGreaterThan(0);
    expect(imageWidths.every((w) => w === 320 * 3)).toBe(true);
    // An export is not a library save: the vault still holds only the seeded PNG.
    expect(await pngFiles(vaultDir)).toEqual([`${SCREENSHOT_ID}.png`]);
  } finally {
    await teardown();
  }
});
