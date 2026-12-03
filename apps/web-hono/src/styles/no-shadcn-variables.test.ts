import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const SRC = path.resolve(import.meta.dirname, "..");
const SHADCN_VARIABLE =
  /var\(--(background|foreground|muted|muted-foreground|border|input|ring|card|card-foreground|popover|popover-foreground|primary|primary-foreground|secondary|secondary-foreground|accent|accent-foreground|destructive|radius)\s*[,)]/;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return /\.(css|ts|tsx)$/.test(entry.name) && !entry.name.endsWith(".test.ts") ? [full] : [];
  });
}

describe("the app's colors", () => {
  it("read the --kaipu-* tokens, not the shadcn variables @kaipu/web-ui used to define", () => {
    const offenders = sourceFiles(SRC).filter((file) =>
      SHADCN_VARIABLE.test(readFileSync(file, "utf8")),
    );
    expect(offenders.map((file) => path.relative(SRC, file))).toEqual([]);
  });
});
