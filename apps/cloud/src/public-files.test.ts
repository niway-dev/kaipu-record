// @vitest-environment node
/**
 * On `kaipu.app` the website's Worker answers a path with its own file before it asks this app, so
 * a public file that only exists here is never served there.
 */
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ours = path.resolve(import.meta.dirname, "../public");
const website = path.resolve(import.meta.dirname, "../../web-hono/public");

describe("public files", () => {
  it("also exist in the website's public folder", () => {
    const files = readdirSync(ours, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => path.relative(ours, path.join(entry.parentPath, entry.name)));

    expect(files.length).toBeGreaterThan(0);
    expect(files.filter((file) => !existsSync(path.join(website, file)))).toEqual([]);
  });
});
