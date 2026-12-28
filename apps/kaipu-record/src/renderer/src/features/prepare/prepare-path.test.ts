import { describe, expect, it } from "vitest";
import { prepareNewPath, preparePath } from "./prepare-path";

describe("preparePath", () => {
  it.each([
    ["clip", "/export/clip"],
    ["two words", "/export/two%20words"],
    ["a/b", "/export/a%2Fb"],
    ["a?b", "/export/a%3Fb"],
    ["a#b", "/export/a%23b"],
    ["100%", "/export/100%25"],
  ])("keeps %s in a single path segment without a destination", (id, expected) => {
    expect(preparePath(id)).toBe(expected);
  });

  it("appends the destination after the encoded recording id", () => {
    expect(preparePath("a/b?c", "youtube")).toBe("/export/a%2Fb%3Fc?to=youtube");
  });
});

describe("prepareNewPath", () => {
  it("opens Export without a query when no destination is selected", () => {
    expect(prepareNewPath()).toBe("/export");
    expect(prepareNewPath(null)).toBe("/export");
  });

  it("preselects a destination without a recording", () => {
    expect(prepareNewPath("youtube")).toBe("/export?to=youtube");
  });
});
