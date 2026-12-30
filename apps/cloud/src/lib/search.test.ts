import { describe, expect, it } from "vitest";

import { parseDesktopAuthQuery, pickDesktopSearch } from "./desktop-auth";
import { parseSearch, stringifySearch } from "./search";

const base =
  "?client_id=kaipu-desktop&state=12345678&code_challenge=E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";

describe("search params", () => {
  it("keeps every value as the text in the URL", () => {
    expect(parseSearch(`${base}&port=8080`)).toMatchObject({ state: "12345678", port: "8080" });
    expect(
      parseDesktopAuthQuery(pickDesktopSearch(parseSearch(`${base}&port=8080`))),
    ).not.toBeNull();
  });

  it.each(["1e4", "08080", "8080@evil.com", "8080.0"])(
    "does not turn port=%s into a port",
    (port) => {
      expect(
        parseDesktopAuthQuery(pickDesktopSearch(parseSearch(`${base}&port=${port}`))),
      ).toBeNull();
    },
  );

  it("writes the values back unquoted", () => {
    expect(stringifySearch({ state: "123", redirect: "/videos", error: undefined })).toBe(
      "?state=123&redirect=%2Fvideos",
    );
    expect(stringifySearch({})).toBe("");
  });
});
