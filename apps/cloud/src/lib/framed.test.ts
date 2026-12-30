import { describe, expect, it } from "vitest";

import { isFramed } from "./framed";

describe("isFramed", () => {
  it("is false for a page that is its own top window", () => {
    expect(isFramed()).toBe(false);
  });

  it("is true when the top window is another one", () => {
    expect(isFramed({ self: {}, top: {} })).toBe(true);
  });
});
