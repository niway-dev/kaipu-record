/**
 * The whole app over a memory history: real router, routes and auth client. Only the server is
 * fake, at `fetch`.
 */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createMemoryHistory } from "@tanstack/react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { App } from "./app";
import { readDiscovery } from "./lib/discovery";
import { createAppRouter } from "./router";
import { DISCOVERY, fakeDiscoveryResponse } from "./test/discovery";
// The code the server refuses a sign-up with; the form keeps its own copy of the string.
import { SIGNUP_NOT_ALLOWED as SERVER_CODE } from "../convex/lib/signupGate";
import { SIGNUP_NOT_ALLOWED } from "./components/auth/sign-up-form";

// The auth client keeps the `fetch` it finds when its module loads, so the stand-in is in place
// before the imports and each test swaps what answers it.
const network = vi.hoisted(() => {
  const network = {
    answer: (_input: RequestInfo | URL): Promise<Response> => Promise.reject(new Error("unset")),
    requests: [] as string[],
  };
  globalThis.fetch = async (input) => {
    network.requests.push(String(input instanceof Request ? input.url : input));
    return network.answer(input);
  };
  return network;
});

const TOKEN = "session-token-that-stays-in-the-cookie";
const user = { id: "u1", name: "Ada Lovelace", email: "ada@example.com", emailVerified: true };

/** A server with no session until the visitor signs in. */
function fakeServer() {
  let signedIn = false;
  return async (input: RequestInfo | URL): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : String(input), location.href);
    if (url.pathname === "/api/auth/sign-in/email") {
      signedIn = true;
      return Response.json({ redirect: false, token: TOKEN, user });
    }
    if (url.pathname === "/api/auth/get-session") {
      return Response.json(signedIn ? { user, session: { token: TOKEN } } : null);
    }
    throw new Error(`unexpected request: ${url.pathname}`);
  };
}

function open(path: string, discovery = Promise.resolve(DISCOVERY)) {
  const history = createMemoryHistory({ initialEntries: [path] });
  render(<App discovery={discovery} router={createAppRouter(history)} />);
  return history;
}

const query =
  "client_id=kaipu-desktop&state=12345678&code_challenge=E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";

beforeEach(() => {
  network.answer = fakeServer();
  network.requests = [];
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
});

describe("the app", () => {
  it("sends a signed-out visitor from / to sign-in", async () => {
    const history = open("/");
    expect(await screen.findByRole("heading", { name: "Welcome back" })).toBeTruthy();
    expect(history.location.pathname).toBe("/auth/login");
  });

  it("a refused Google sign-up lands on its tab, with the reason and the redirect", async () => {
    open("/auth/signup?redirect=%2Fvideos%2Fprofile&error=SIGNUP_NOT_ALLOWED");
    expect(await screen.findByRole("heading", { name: "Create your account" })).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toContain("invited");
    expect(screen.getByRole("link", { name: "Sign in" }).getAttribute("href")).toBe(
      "/auth/login?redirect=%2Fvideos%2Fprofile",
    );
  });

  it("writes no token to storage after any sign-in answer", async () => {
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    const history = open("/auth/login");
    fireEvent.click(await screen.findByRole("button", { name: "Continue with email" }));
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: user.email } });
    fireEvent.change(screen.getByLabelText("Password"), {
      target: { value: "correct horse battery" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    await waitFor(() => expect(history.location.pathname).toBe("/videos"));
    expect(network.requests.some((url) => url.includes("/api/auth/sign-in/email"))).toBe(true);
    expect(setItem.mock.calls.filter((call) => call.join(" ").includes(TOKEN))).toEqual([]);
    expect(JSON.stringify({ ...localStorage, ...sessionStorage })).not.toContain(TOKEN);
  });

  it.each(["80", "1023", "65536", "08080", "1e4", "8080@evil.com"])(
    "shows the error page for port=%s",
    async (port) => {
      open(`/auth/desktop?${query}&port=${encodeURIComponent(port)}`);
      expect(
        await screen.findByRole("heading", { name: "Open sign-in from the Kaipu app" }),
      ).toBeTruthy();
      expect(screen.queryByLabelText("Email")).toBeNull();
    },
  );

  it("keeps an all-digit state as text, and offers the sign-in form", async () => {
    open(`/auth/desktop?${query}&port=43117`);
    expect(await screen.findByRole("button", { name: "Continue with Google" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Create account" }).getAttribute("href")).toBe(
      `/auth/desktop?${query}&port=43117&intent=sign-up`,
    );
  });

  it("says the server cannot be reached when discovery fails", async () => {
    open(
      "/auth/login",
      readDiscovery(async () => new Response("<html></html>", { status: 503 })),
    );
    expect(await screen.findByRole("heading", { name: "Can't reach the server" })).toBeTruthy();
    expect(screen.queryByLabelText("Email")).toBeNull();
  });

  it("reads what the server offers from the discovery document", async () => {
    open(
      "/auth/signup",
      readDiscovery(async () =>
        fakeDiscoveryResponse({
          ...DISCOVERY,
          signup: "allowlist",
          authMethods: { emailPassword: true, google: false, passwordReset: false },
        }),
      ),
    );
    expect(await screen.findByText("This server only accepts invited addresses.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Google/ })).toBeNull();
  });

  it("answers an unknown page", async () => {
    open("/nope");
    expect(await screen.findByRole("heading", { name: "Page not found" })).toBeTruthy();
  });

  it("uses the server's code for a refused sign-up", () => {
    expect(SIGNUP_NOT_ALLOWED).toBe(SERVER_CODE);
  });
});
