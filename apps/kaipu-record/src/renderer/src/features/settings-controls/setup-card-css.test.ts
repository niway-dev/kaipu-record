import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync(resolve(__dirname, "setup-card.module.css"), "utf8");

describe("setup-card.module.css", () => {
  it.each(["toggle", "device"])(
    "gives the %s zone its own hover and focus-visible state",
    (zone) => {
      expect(css).toMatch(new RegExp(`\\.${zone}:hover`));
      expect(css).toMatch(new RegExp(`\\.${zone}:focus-visible`));
    },
  );

  it("uses the pink open border for an ON card only; an OFF open card is neutral", () => {
    const open = css.match(/\n\.card\[data-open\] \{[^}]*\}/)?.[0] ?? "";
    expect(open).not.toMatch(/246, 5, 92/);
    expect(css).toMatch(/\.card\[data-active\]\[data-open\] \{[^}]*246, 5, 92/);
  });

  it("keeps an aria-disabled left zone from lighting up on hover, ON or OFF", () => {
    const guard = ':not([aria-disabled="true"])';
    expect(css).toMatch(
      /\.toggle:hover:not\(:disabled\):not\(\[aria-disabled="true"\]\),\n\.device:hover/,
    );
    expect(css).toContain(`.card[data-active] .toggle:hover:not(:disabled)${guard}`);
  });
});
