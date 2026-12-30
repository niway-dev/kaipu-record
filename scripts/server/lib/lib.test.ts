import { describe, expect, it } from "bun:test";

import { parseFlags } from "./context";
import { corsAllows, parseAccounts, r2Endpoint } from "./r2";
import { Redactor } from "./redact";
import { spawnRunner } from "./run";

describe("parseAccounts", () => {
  it("reads the table wrangler whoami prints", () => {
    const table = [
      "┌──────────────┬──────────────────────────────────┐",
      "│ Account Name │ Account ID                       │",
      "├──────────────┼──────────────────────────────────┤",
      "│ (redacted)   │ 0123456789abcdef0123456789abcdef │",
      "├──────────────┼──────────────────────────────────┤",
      "│ Second one   │ fedcba9876543210fedcba9876543210 │",
      "└──────────────┴──────────────────────────────────┘",
    ].join("\n");

    expect(parseAccounts(table)).toEqual([
      { name: "(redacted)", id: "0123456789abcdef0123456789abcdef" },
      { name: "Second one", id: "fedcba9876543210fedcba9876543210" },
    ]);
  });
});

describe("corsAllows", () => {
  const rules =
    "allowed_origins:  https://a.example.com, https://b.example.com\nallowed_methods:  GET, HEAD, PUT";

  it("needs the exact origin and the three methods", () => {
    expect(corsAllows(rules, "https://b.example.com")).toBe(true);
    expect(corsAllows(rules, "https://example.com")).toBe(false);
    expect(corsAllows(rules.replace(", PUT", ""), "https://a.example.com")).toBe(false);
    expect(corsAllows("", "https://a.example.com")).toBe(false);
  });
});

describe("r2Endpoint", () => {
  it("puts the jurisdiction in the host", () => {
    expect(r2Endpoint("abc")).toBe("https://abc.r2.cloudflarestorage.com");
    expect(r2Endpoint("abc", "eu")).toBe("https://abc.eu.r2.cloudflarestorage.com");
  });
});

describe("parseFlags", () => {
  it("rejects a flag the command does not have", () => {
    expect(() => parseFlags(["--force"])).toThrow();
    expect(parseFlags(["--force"], ["force"]).force).toBe(true);
    expect(parseFlags(["--jurisdiction", "eu"], ["jurisdiction"]).jurisdiction).toBe("eu");
    expect(() => parseFlags(["--jurisdiction", "EU/x"], ["jurisdiction"])).toThrow();
  });
});

describe("Redactor", () => {
  it("replaces a secret that contains another one whole", () => {
    const redactor = new Redactor();
    redactor.add("secret-value");
    redactor.add("secret-value-longer");

    expect(redactor.text("a secret-value-longer b secret-value")).toBe("a [redacted] b [redacted]");
  });
});

describe("spawnRunner", () => {
  it("passes input on standard input, not in the arguments", async () => {
    const result = await spawnRunner(["cat"], { cwd: import.meta.dir, input: "piped value" });

    expect(result).toEqual({ code: 0, stdout: "piped value", stderr: "" });
  });

  it("reports a program that is not there", async () => {
    const result = await spawnRunner(["kaipu-no-such-program"], { cwd: import.meta.dir });

    expect(result.code).toBe(127);
  });
});
