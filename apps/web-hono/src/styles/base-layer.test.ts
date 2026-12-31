import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (file: string) => readFileSync(new URL(file, import.meta.url), "utf8");

describe("the app's own reset", () => {
  it("lives in the lowest layer, declared before anything else in index.css", () => {
    const index = read("../index.css");
    expect(index.indexOf("@layer base, kaipu-landing;")).toBeGreaterThanOrEqual(0);
    expect(index.indexOf("@layer base, kaipu-landing;")).toBeLessThan(index.indexOf("@import"));
    expect(index).toContain('@import "./styles/base.css"');
    expect(read("./base.css")).toMatch(/^@layer base \{/m);
  });

  it("is declared ahead of the landing layer wherever the landing sheet can load first", () => {
    const landing = read("./landing.css");
    const order = landing.indexOf("@layer base, kaipu-landing;");
    expect(order).toBeGreaterThanOrEqual(0);
    expect(order).toBeLessThan(landing.indexOf("@import"));
  });

  it("resets what the pages used to get from Preflight", () => {
    const base = read("./base.css");
    for (const declaration of [
      "box-sizing: border-box",
      "border: 0 solid",
      "list-style: none",
      "line-height: 1.5",
      "font: inherit",
    ]) {
      expect(base).toContain(declaration);
    }
  });
});

describe("the document element", () => {
  it("carries no theme class: the theme comes from the landing cookie and data-theme", () => {
    expect(read("../routes/__root.tsx")).not.toMatch(/className=\{[^}]*"dark"/);
  });
});
