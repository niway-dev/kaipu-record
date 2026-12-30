import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_LANDING_THEME,
  LANDING_THEME_COOKIE,
  readLandingThemeCookie,
} from "./landing-theme";

function readFrom(cookie: string) {
  vi.stubGlobal("document", { cookie });
  return readLandingThemeCookie();
}

describe("readLandingThemeCookie", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("reads a saved theme, alone or among other cookies", () => {
    expect(readFrom(`${LANDING_THEME_COOKIE}=light`)).toBe("light");
    expect(readFrom(`${LANDING_THEME_COOKIE}=dark`)).toBe("dark");
    expect(readFrom(`locale=es; ${LANDING_THEME_COOKIE}=light; other=1`)).toBe("light");
  });

  it("falls back to the default when the cookie is missing or its value is unknown", () => {
    expect(readFrom("")).toBe(DEFAULT_LANDING_THEME);
    expect(readFrom("locale=es")).toBe(DEFAULT_LANDING_THEME);
    expect(readFrom(`old_${LANDING_THEME_COOKIE}=light`)).toBe(DEFAULT_LANDING_THEME);
    expect(readFrom(`${LANDING_THEME_COOKIE}=`)).toBe(DEFAULT_LANDING_THEME);
    expect(readFrom(`${LANDING_THEME_COOKIE}=blue`)).toBe(DEFAULT_LANDING_THEME);
  });

  it("falls back to the default, without throwing, when the value is badly encoded", () => {
    expect(readFrom(`${LANDING_THEME_COOKIE}=%E0%A4%A`)).toBe(DEFAULT_LANDING_THEME);
    expect(readFrom(`${LANDING_THEME_COOKIE}=%; locale=es`)).toBe(DEFAULT_LANDING_THEME);
  });
});
