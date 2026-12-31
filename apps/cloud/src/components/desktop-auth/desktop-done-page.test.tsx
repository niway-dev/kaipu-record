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

beforeEach(() => {
  vi.useFakeTimers();
  mocks.getAuthorizationCode.mockReset().mockReturnValue(COOKIE_VALUE);
  window.history.replaceState(null, "", `${DONE_PATH}?client_id=kaipu-desktop&port=43117`);
  document.cookie = `better-auth.kaipu-desktop=${COOKIE_VALUE}; path=/`;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  document.cookie = "better-auth.kaipu-desktop=; max-age=0; path=/";
});

const advance = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

const appLink = () => screen.queryByRole("link", { name: "Open Kaipu" });

const codeField = () => screen.getByLabelText("Sign-in code") as HTMLTextAreaElement;

describe("DesktopDonePage", () => {
  it("offers the app's port on this computer, in a new tab, with the code and the state", async () => {
    renderWithProviders(<DesktopDonePage query={withPort} session={session} />);
    expect(screen.getByRole("heading", { name: "Returning to Kaipu…" })).toBeTruthy();
    await advance(CODE_POLL_INTERVAL_MS);
    const link = appLink()!;
    expect(link.getAttribute("href")).toBe(
      `http://127.0.0.1:43117/callback?code=${COOKIE_VALUE}&state=${query.state}`,
    );
    // A new tab keeps this page, and the code, when no app is listening.
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
  });

  it("clears the code cookie and the query, and keeps the code to paste beside the link", async () => {
    renderWithProviders(<DesktopDonePage query={withPort} session={session} />);
    expect(document.cookie).toContain("better-auth.kaipu-desktop=");
    await advance(CODE_POLL_INTERVAL_MS);
    expect(document.cookie).not.toContain("better-auth.kaipu-desktop=");
    expect(window.location.search).toBe("");
    expect(window.location.pathname).toBe(DONE_PATH);
    expect(codeField().value).toBe(COOKIE_VALUE);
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
    expect(appLink()).toBeNull();
    expect(codeField().value).toBe(COOKIE_VALUE);
    expect(screen.queryByRole("heading", { name: /Nothing happened/ })).toBeNull();
    expect(document.cookie).not.toContain("better-auth.kaipu-desktop=");
  });

  it("goes nowhere and reads no code when the query is not one the app sends", async () => {
    renderWithProviders(<DesktopDonePage query={null} session={session} />);
    await advance(CODE_WAIT_MS);
    expect(screen.getByRole("heading", { name: "Open sign-in from the Kaipu app" })).toBeTruthy();
    expect(mocks.getAuthorizationCode).not.toHaveBeenCalled();
    expect(appLink()).toBeNull();
  });

  it("after an email sign-up, also says to check the email without holding the app back", async () => {
    renderWithProviders(<DesktopDonePage query={withPort} session={session} checkEmail />);
    await advance(CODE_POLL_INTERVAL_MS);
    expect(screen.getByText("Check your email")).toBeTruthy();
    expect(screen.getByText(/Open it to activate Kaipu Cloud/)).toBeTruthy();
    expect(appLink()).toBeTruthy();
  });

  it("keeps the email notice once the query is gone from the URL", async () => {
    const view = renderWithProviders(<DesktopDonePage query={withPort} checkEmail />);
    await advance(CODE_POLL_INTERVAL_MS);
    // What the route passes after the page strips its own query.
    view.rerender(<DesktopDonePage query={null} checkEmail={false} />);
    expect(screen.getByText("Check your email")).toBeTruthy();
    expect(appLink()).toBeTruthy();
  });

  it("speaks Spanish", async () => {
    renderWithProviders(<DesktopDonePage query={withPort} session={session} />, "es");
    await advance(CODE_POLL_INTERVAL_MS);
    expect(screen.getByRole("button", { name: "Copiar código" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Abrir Kaipu" })).toBeTruthy();
  });

  it("waits for a cookie that arrives late", async () => {
    mocks.getAuthorizationCode.mockReturnValueOnce(null).mockReturnValueOnce(null);
    renderWithProviders(<DesktopDonePage query={withPort} />);
    await advance(CODE_POLL_INTERVAL_MS * 2);
    expect(appLink()).toBeNull();
    await advance(CODE_POLL_INTERVAL_MS);
    expect(appLink()).toBeTruthy();
  });

  it("says there is no code when none shows up", async () => {
    mocks.getAuthorizationCode.mockReturnValue(null);
    renderWithProviders(<DesktopDonePage query={withPort} />);
    await advance(CODE_WAIT_MS + CODE_POLL_INTERVAL_MS);
    expect(screen.getByRole("heading", { name: "No sign-in code here" })).toBeTruthy();
    expect(appLink()).toBeNull();
  });
});
