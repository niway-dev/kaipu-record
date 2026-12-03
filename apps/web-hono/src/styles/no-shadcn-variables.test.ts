import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const SRC = path.resolve(import.meta.dirname, "..");
// The shadcn variables @kaipu/web-ui defined, and the Tailwind theme aliases (`--color-*`,
// `--radius-*`, `--font-sans`) the removed Tailwind setup generated from them.
const SHADCN_VARIABLE =
  /var\(--(background|foreground|muted|muted-foreground|border|input|ring|card|card-foreground|popover|popover-foreground|primary|primary-foreground|secondary|secondary-foreground|accent|accent-foreground|destructive|radius|color-[\w-]+|radius-[\w-]+|font-sans)\s*[,)]/;

// Test files are excluded from the scan, `.test.ts` and `.test.tsx` alike: a test may name the
// variables it guards against, and it never ships to the browser.
function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return /\.(css|ts|tsx)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [full] : [];
  });
}

describe("the app's colors", () => {
  it("read the --kaipu-* tokens, not the shadcn variables @kaipu/web-ui used to define", () => {
    const offenders = sourceFiles(SRC).filter((file) =>
      SHADCN_VARIABLE.test(readFileSync(file, "utf8")),
    );
    expect(offenders.map((file) => path.relative(SRC, file))).toEqual([]);
  });

  it.each(["var(--color-red-500)", "var(--radius-md)", "var(--font-sans)", "var(--radius)"])(
    "flags the removed Tailwind alias %s",
    (usage) => {
      expect(SHADCN_VARIABLE.test(`color: ${usage};`)).toBe(true);
    },
  );

  it("does not flag the --kaipu-* tokens", () => {
    expect(SHADCN_VARIABLE.test("color: var(--kaipu-text-muted);")).toBe(false);
    expect(SHADCN_VARIABLE.test("color: var(--kl-pink-tx);")).toBe(false);
  });
});
