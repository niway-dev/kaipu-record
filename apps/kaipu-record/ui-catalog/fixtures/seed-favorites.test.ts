import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { FIXTURE_FILES, RECORDING_CUTS } from "./make-fixtures";
import { ITEM_IDS, seedCatalogVault } from "./seed-vault";

describe("the favourites seed", () => {
  const tempDirs: string[] = [];
  afterAll(() => {
    for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
  });

  async function seed(favorites: boolean): Promise<string> {
    const fixtures = mkdtempSync(path.join(tmpdir(), "kaipu-seed-fixtures-"));
    tempDirs.push(fixtures);
    const names = [
      FIXTURE_FILES.countdown,
      FIXTURE_FILES.joinedCut,
      FIXTURE_FILES.joinedSquareCut,
      FIXTURE_FILES.thumbnail,
      FIXTURE_FILES.webcam,
      FIXTURE_FILES.gif,
      FIXTURE_FILES.colorsShot,
      FIXTURE_FILES.photoShot,
      ...FIXTURE_FILES.screens,
      ...RECORDING_CUTS.map(FIXTURE_FILES.cut),
    ];
    for (const name of names) writeFileSync(path.join(fixtures, name), name);
    const vault = mkdtempSync(path.join(tmpdir(), "kaipu-seed-vault-"));
    tempDirs.push(vault);
    await seedCatalogVault(vault, {
      now: 1_700_000_000_000,
      content: "demo",
      favorites,
      fixturesDir: fixtures,
    });
    return vault;
  }

  it("stars Release demo and Settings page only when favourites is on", async () => {
    const vault = await seed(true);
    for (const stem of [ITEM_IDS.releaseDemo, ITEM_IDS.settingsShot]) {
      const sidecar = JSON.parse(
        readFileSync(path.join(vault, ".kaipu", `${stem}.json`), "utf8"),
      ) as { favorite?: boolean };
      expect(sidecar.favorite).toBe(true);
    }
    const plain = await seed(false);
    const sidecar = JSON.parse(
      readFileSync(path.join(plain, ".kaipu", `${ITEM_IDS.releaseDemo}.json`), "utf8"),
    ) as { favorite?: boolean };
    expect(sidecar.favorite).toBeUndefined();
  });
});
