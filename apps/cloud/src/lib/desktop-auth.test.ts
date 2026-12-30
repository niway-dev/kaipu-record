import { describe, expect, it } from "vitest";

import {
  authTabHrefs,
  desktopAuthSearch,
  desktopApiQuery,
  desktopDonePath,
  loopbackCallbackUrl,
  parseCheckEmail,
  parseDesktopAuthQuery,
} from "./desktop-auth";

const CHALLENGE = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";
const valid = { client_id: "kaipu-desktop", state: "Ab12Cd34Ef56Gh78", code_challenge: CHALLENGE };

describe("parseDesktopAuthQuery", () => {
  it("accepts the query the desktop app sends", () => {
    expect(parseDesktopAuthQuery(valid)).toEqual(valid);
  });

  it("drops unrelated search params", () => {
    expect(parseDesktopAuthQuery({ ...valid, redirect: "/dashboard" })).toEqual(valid);
  });

  it.each([
    ["missing client_id", { ...valid, client_id: undefined }],
    ["another client_id", { ...valid, client_id: "electron" }],
    ["missing state", { ...valid, state: undefined }],
    ["empty state", { ...valid, state: "" }],
    ["state with markup", { ...valid, state: "<script>" }],
    ["missing challenge", { ...valid, code_challenge: undefined }],
    ["short challenge", { ...valid, code_challenge: "abc" }],
    ["plain-method challenge", { ...valid, code_challenge: `${CHALLENGE}=` }],
  ])("rejects %s", (_label, search) => {
    expect(parseDesktopAuthQuery(search)).toBeNull();
  });
});

describe("desktop paths", () => {
  it("round-trips the query through the search string", () => {
    const params = Object.fromEntries(new URLSearchParams(desktopAuthSearch(valid)));
    expect(parseDesktopAuthQuery(params)).toEqual(valid);
  });

  it("lands on the done page with the same query", () => {
    expect(desktopDonePath(valid)).toBe(
      `/auth/desktop/done?client_id=kaipu-desktop&state=Ab12Cd34Ef56Gh78&code_challenge=${CHALLENGE}`,
    );
  });

  it("marks an email sign-up on the done page, and reads the flag back", () => {
    const path = desktopDonePath(valid, { checkEmail: true });
    expect(path).toBe(`${desktopDonePath(valid)}&check_email=1`);
    const params = Object.fromEntries(new URLSearchParams(path.split("?")[1]));
    expect(parseCheckEmail(params.check_email)).toBe(true);
    expect(parseDesktopAuthQuery(params)).toEqual(valid);
    expect(parseCheckEmail(undefined)).toBe(false);
    expect(parseCheckEmail("yes")).toBe(false);
  });

  it("keeps the redirect on the web tabs", () => {
    expect(authTabHrefs({ redirect: "/dashboard/settings" })).toEqual({
      signIn: "/auth/login?redirect=%2Fdashboard%2Fsettings",
      signUp: "/auth/signup?redirect=%2Fdashboard%2Fsettings",
    });
    expect(authTabHrefs({})).toEqual({ signIn: "/auth/login", signUp: "/auth/signup" });
  });

  it("keeps the app's query on the desktop tabs, which are one route", () => {
    const { signIn, signUp } = authTabHrefs({ desktop: valid, redirect: "/ignored" });
    expect(signIn).toBe(`/auth/desktop${desktopAuthSearch(valid)}`);
    expect(signUp).toBe(`/auth/desktop${desktopAuthSearch(valid)}&intent=sign-up`);
    const params = Object.fromEntries(new URLSearchParams(signUp.split("?")[1]));
    expect(parseDesktopAuthQuery(params)).toEqual(valid);
    expect(params.intent).toBe("sign-up");
  });
});

describe("loopback port", () => {
  it.each(["1024", "8080", "65535"])("accepts %s", (port) => {
    expect(parseDesktopAuthQuery({ ...valid, port })).toEqual({ ...valid, port });
    expect(loopbackCallbackUrl(port, "c", "s")).toBe(
      `http://127.0.0.1:${port}/callback?code=c&state=s`,
    );
  });

  it.each(["80", "1023", "65536", "08080", "1e4", "8080@evil.com", "8080.0", " 8080", "", "-1"])(
    "rejects %j",
    (port) => {
      expect(parseDesktopAuthQuery({ ...valid, port })).toBeNull();
      expect(() => loopbackCallbackUrl(port, "c", "s")).toThrow();
    },
  );

  it("cannot be moved to another host by the code or the state", () => {
    const url = new URL(loopbackCallbackUrl("8080", "a&b#@evil.example/", "?x=1"));
    expect(url.origin).toBe("http://127.0.0.1:8080");
    expect(url.pathname).toBe("/callback");
    expect(url.searchParams.get("code")).toBe("a&b#@evil.example/");
    expect(url.searchParams.get("state")).toBe("?x=1");
  });

  it("travels with the query between pages but not to the API", () => {
    const query = { ...valid, port: "8080" };
    expect(desktopDonePath(query)).toContain("&port=8080");
    expect(authTabHrefs({ desktop: query }).signUp).toContain("&port=8080");
    expect(desktopApiQuery(query)).toEqual(valid);
  });
});
