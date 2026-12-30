import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { renderWithProviders } from "@/test/render";
import type { AuthSession } from "@/lib/types";

const mocks = vi.hoisted(() => ({ getAuthorizationCode: vi.fn<() => string | null>() }));

vi.mock("@/lib/desktop-auth-client", () => ({
  desktopAuthClient: { electron: { getAuthorizationCode: mocks.getAuthorizationCode } },
}));

import { CODE_POLL_INTERVAL_MS, CODE_WAIT_MS, DesktopDonePage } from "./desktop-done-page";

// What the plugin's cookie holds: base64url of {"identifier":"<32 chars>","state":"<state>"}.
const COOKIE_VALUE = Buffer.from(
  JSON.stringify({ identifier: "a".repeat(32), state: "Ab12Cd34Ef56Gh78" }),
).toString("base64url");
const query = {
  client_id: "kaipu-desktop",
  state: "Ab12Cd34Ef56Gh78",
  code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
};
const withPort = { ...query, port: "43117" };
const session = {
  user: { name: "Ada Lovelace", email: "ada@example.com" },
  session: {},
} as unknown as AuthSession;

const DONE_PATH = "/auth/desktop/done";
const realLocation = window.location;
const assign = vi.fn<(url: string) => void>();
/** The address bar's query at the moment the page leaves. */
let queryOnLeave: string | null = null;

beforeEach(() => {
  vi.useFakeTimers();
  mocks.getAuthorizationCode.mockReset().mockReturnValue(COOKIE_VALUE);
  window.history.replaceState(null, "", `${DONE_PATH}?client_id=kaipu-desktop&port=43117`);
  document.cookie = `better-auth.kaipu-desktop=${COOKIE_VALUE}; path=/`;
  queryOnLeave = null;
  assign.mockReset().mockImplementation(() => {
    queryOnLeave = realLocation.search;
  });
  // jsdom does not navigate; only `assign` is replaced, the address is still the real one.
  Object.defineProperty(window, "location", {
    value: {
      assign,
      get pathname() {
        return realLocation.pathname;
      },
    },
    configurable: true,
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  Object.defineProperty(window, "location", { value: realLocation, configurable: true });
  document.cookie = "better-auth.kaipu-desktop=; max-age=0; path=/";
});

const advance = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

const codeField = () => screen.getByLabelText("Sign-in code") as HTMLTextAreaElement;

describe("DesktopDonePage", () => {
  it("leaves for the app's port on this computer with the code and the state", async () => {
    renderWithProviders(<DesktopDonePage query={withPort} session={session} />);
    expect(screen.getByRole("heading", { name: "Returning to Kaipu…" })).toBeTruthy();
    await advance(CODE_POLL_INTERVAL_MS);
    expect(assign).toHaveBeenCalledExactlyOnceWith(
      `http://127.0.0.1:43117/callback?code=${COOKIE_VALUE}&state=${query.state}`,
    );
  });

  it("clears the code cookie and the query before it leaves", async () => {
    renderWithProviders(<DesktopDonePage query={withPort} session={session} />);
    expect(document.cookie).toContain("better-auth.kaipu-desktop=");
    await advance(CODE_POLL_INTERVAL_MS);
    expect(document.cookie).not.toContain("better-auth.kaipu-desktop=");
    expect(queryOnLeave).toBe("");
    expect(realLocation.pathname).toBe(DONE_PATH);
  });

  it("always shows the code to paste, with the account", async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });

    renderWithProviders(<DesktopDonePage query={withPort} session={session} />);
    await advance(CODE_POLL_INTERVAL_MS);

    expect(screen.getByRole("heading", { name: "You're signed in" })).toBeTruthy();
    expect(screen.getByText("ada@example.com")).toBeTruthy();
    expect(
      screen.getByRole("heading", { name: "Nothing happened? Copy this code into Kaipu." }),
    ).toBeTruthy();
    expect(codeField().value).toBe(COOKIE_VALUE);

    fireEvent.click(screen.getByRole("button", { name: "Copy code" }));
    await advance(0);
    // The desktop's authenticate({ token }) base64url-decodes this value into {identifier, state}.
    expect(writeText).toHaveBeenCalledWith(COOKIE_VALUE);
    expect(screen.getByText("Code copied. Paste it in the Kaipu app.")).toBeTruthy();
  });

  it("only shows the code to an app that sent no port", async () => {
    renderWithProviders(<DesktopDonePage query={query} session={session} />);
    await advance(CODE_POLL_INTERVAL_MS);
    expect(assign).not.toHaveBeenCalled();
    expect(codeField().value).toBe(COOKIE_VALUE);
    expect(screen.queryByRole("heading", { name: /Nothing happened/ })).toBeNull();
    expect(document.cookie).not.toContain("better-auth.kaipu-desktop=");
  });

  it("goes nowhere and reads no code when the query is not one the app sends", async () => {
    renderWithProviders(<DesktopDonePage query={null} session={session} />);
    await advance(CODE_WAIT_MS);
    expect(screen.getByRole("heading", { name: "Open sign-in from the Kaipu app" })).toBeTruthy();
    expect(mocks.getAuthorizationCode).not.toHaveBeenCalled();
    expect(assign).not.toHaveBeenCalled();
  });

  it("after an email sign-up, also says to check the email without holding the app back", async () => {
    renderWithProviders(<DesktopDonePage query={withPort} session={session} checkEmail />);
    await advance(CODE_POLL_INTERVAL_MS);
    expect(screen.getByText("Check your email")).toBeTruthy();
    expect(screen.getByText(/Open it to activate Kaipu Cloud/)).toBeTruthy();
    expect(assign).toHaveBeenCalledTimes(1);
  });

  it("speaks Spanish", async () => {
    renderWithProviders(<DesktopDonePage query={withPort} session={session} />, "es");
    await advance(CODE_POLL_INTERVAL_MS);
    expect(screen.getByRole("button", { name: "Copiar código" })).toBeTruthy();
  });

  it("waits for a cookie that arrives late", async () => {
    mocks.getAuthorizationCode.mockReturnValueOnce(null).mockReturnValueOnce(null);
    renderWithProviders(<DesktopDonePage query={withPort} />);
    await advance(CODE_POLL_INTERVAL_MS * 2);
    expect(assign).not.toHaveBeenCalled();
    await advance(CODE_POLL_INTERVAL_MS);
    expect(assign).toHaveBeenCalledTimes(1);
  });

  it("says there is no code when none shows up", async () => {
    mocks.getAuthorizationCode.mockReturnValue(null);
    renderWithProviders(<DesktopDonePage query={withPort} />);
    await advance(CODE_WAIT_MS + CODE_POLL_INTERVAL_MS);
    expect(screen.getByRole("heading", { name: "No sign-in code here" })).toBeTruthy();
    expect(assign).not.toHaveBeenCalled();
  });
});
