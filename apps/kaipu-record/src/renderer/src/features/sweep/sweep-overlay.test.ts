import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync(path.join(__dirname, "sweep-overlay.module.css"), "utf8");

describe("Sweep overlay CSS", () => {
  it("never hides the whole overlay for reduced motion", () => {
    expect(css).not.toMatch(/:global\(\.reduced-motion\)\s+\.overlay/);
  });

  it("keeps the fly-out duration at 340 ms and has no stampButton selector", () => {
    expect(css).toContain("0.34s");
    expect(css).not.toContain(".stampButton");
  });
});
