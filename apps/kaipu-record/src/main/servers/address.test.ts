import { describe, expect, it } from "vitest";
import { normalizeServerAddress } from "./address";

describe("normalizeServerAddress", () => {
  it.each([
    ["studio.example.com", "https://studio.example.com"],
    ["  https://Studio.Example.com/  ", "https://studio.example.com"],
    ["https://studio.example.com:443", "https://studio.example.com"],
    ["https://studio.example.com:8443", "https://studio.example.com:8443"],
    ["http://localhost:3000", "http://localhost:3000"],
    ["http://127.0.0.1:3000/", "http://127.0.0.1:3000"],
  ])("reads %j as the origin %s", (typed, origin) => {
    expect(normalizeServerAddress(typed)).toEqual({ ok: true, origin });
  });

  it.each([
    "http://studio.example.com",
    "http://192.168.1.10:3000",
    "http://localhost.example.com",
  ])("refuses plain http outside this computer: %s", (typed) => {
    expect(normalizeServerAddress(typed)).toEqual({ ok: false, reason: "insecure-address" });
  });

  it.each([
    "",
    "   ",
    "kaipu",
    "studio.example.com.",
    "ftp://studio.example.com",
    "javascript:alert(1)",
    "https://user:secret@studio.example.com",
    "https://studio.example.com/api",
    "https://studio.example.com/?a=1",
    "https://studio.example.com#x",
    "https://studio.exa\tmple.com",
    "https://stüdio.example.com",
    "https://studio.example.com\\@evil.example",
    `https://${"a".repeat(2100)}.com`,
  ])("refuses %j", (typed) => {
    expect(normalizeServerAddress(typed)).toEqual({ ok: false, reason: "invalid-address" });
  });

  it("refuses a value that is not text", () => {
    expect(normalizeServerAddress(undefined)).toEqual({ ok: false, reason: "invalid-address" });
    expect(normalizeServerAddress({ origin: "https://a.example" })).toEqual({
      ok: false,
      reason: "invalid-address",
    });
  });
});
