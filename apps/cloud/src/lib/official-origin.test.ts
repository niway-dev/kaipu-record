import { describe, expect, it } from "vitest";

import { isOfficialOrigin } from "./official-origin";

describe("isOfficialOrigin", () => {
  it("is the website's origin and no other", () => {
    expect(isOfficialOrigin("https://kaipu.app")).toBe(true);
    for (const origin of [
      "http://kaipu.app",
      "https://www.kaipu.app",
      "https://kaipu.app.example.com",
      "https://example-123.convex.site",
    ]) {
      expect(isOfficialOrigin(origin), origin).toBe(false);
    }
  });

  it("asks about the page's own origin by default", () => {
    expect(isOfficialOrigin()).toBe(false);
  });
});
