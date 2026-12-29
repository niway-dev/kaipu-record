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

  it("disables the hint animation while dragging, after the animation rules", () => {
    const hintRule = css.indexOf('.cardBase[data-hint="true"]');
    const dragRule = css.lastIndexOf('.cardTop[data-dragging="true"]');
    expect(dragRule).toBeGreaterThan(hintRule);
    expect(css.slice(dragRule, dragRule + 120)).toMatch(/animation:\s*none/);
  });

  it("fits the side columns at the 720px minimum window width", () => {
    expect(css).toMatch(/@media \(max-width: 780px\)/);
    expect(css).toMatch(/@media \(max-width: 780px\)[\s\S]*?\.sideColumn\s*\{[^}]*width:\s*156px/);
  });
});
