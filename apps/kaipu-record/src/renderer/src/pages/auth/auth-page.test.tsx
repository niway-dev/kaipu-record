import { afterEach, describe, expect, it, vi } from "vitest";
import { FREE_ENTITLEMENTS } from "@shared/entitlements";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import type { AuthStatus } from "@shared/types/auth";
import { AuthPage } from "./auth-page";

const SIGNED_IN = {
  kind: "signed-in",
  userId: "user-1",
  email: "a@b.com",
  name: "A",
  entitlements: FREE_ENTITLEMENTS,
} as const;

function Landed(): React.JSX.Element {
  const location = useLocation();
  return <p>landed {location.pathname}</p>;
}

function renderAt(from?: string): void {
  render(
    <MemoryRouter initialEntries={[{ pathname: "/sign-in", state: from ? { from } : undefined }]}>
      <Routes>
        <Route path="/sign-in" element={<AuthPage />} />
        <Route path="/settings" element={<Landed />} />
        <Route path="/library" element={<Landed />} />
      </Routes>
    </MemoryRouter>,
  );
}

/** Capture the broadcast subscription so a test can play the part of main announcing a sign-in. */
function captureBroadcast(): { send(status: AuthStatus): void } {
  let listener: ((status: AuthStatus) => void) | undefined;
  vi.spyOn(window.electronAPI, "onAuthStatusChanged").mockImplementation((cb) => {
    listener = cb;
    return () => {};
  });
  return { send: (status) => listener?.(status) };
}

async function signedOutPage(from?: string): Promise<void> {
  vi.spyOn(window.electronAPI, "getAuthStatus").mockResolvedValue({ kind: "signed-out" });
  renderAt(from);
  await waitFor(() =>
    expect(screen.getByRole("button", { name: /continue with google/i })).toBeEnabled(),
  );
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("AuthPage", () => {
  const PASSWORD = "correct horse battery";

  function type(label: RegExp, value: string): void {
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  }

  it("offers Google, then email and password, then Create account", async () => {
    await signedOutPage();

    const buttons = screen.getAllByRole("button").map((button) => button.textContent?.trim());
    expect(buttons).toEqual([
      "Back",
      "Change server",
      "Continue with Google",
      "Sign in",
      "Create account",
    ]);
    expect(screen.getByLabelText("Password")).toHaveAttribute("type", "password");
    expect(screen.getByLabelText("Email")).toBeInTheDocument();
    expect(screen.queryByLabelText("Name")).not.toBeInTheDocument();
    // The cloud promo copy stays.
    expect(screen.getByText(/250 MB free/i)).toBeInTheDocument();
  });

  it("names another server and never offers Kaipu Cloud there", async () => {
    const builtIn = window.electronAPI.server;
    Object.assign(window.electronAPI, { server: { ...builtIn, kind: "custom", name: "Studio" } });
    try {
      await signedOutPage();

      expect(screen.getByText(/signing in to studio/i)).toBeInTheDocument();
      expect(screen.getByText(/share links and uploads/i)).toBeInTheDocument();
      expect(screen.queryByText(/kaipu cloud/i)).not.toBeInTheDocument();
    } finally {
      Object.assign(window.electronAPI, { server: builtIn });
    }
  });

  it("signs in with the form and returns to the route that opened it", async () => {
    const submit = vi
      .spyOn(window.electronAPI, "signInWithEmail")
      .mockResolvedValue({ ok: true, status: SIGNED_IN });
    await signedOutPage("/library");
    const button = screen.getByRole("button", { name: "Sign in" });
    expect(button).toBeDisabled();

    type(/email/i, "a@b.com");
    type(/password/i, PASSWORD);
    fireEvent.click(button);

    expect(submit).toHaveBeenCalledExactlyOnceWith({
      intent: "sign-in",
      email: "a@b.com",
      password: PASSWORD,
    });
    await waitFor(() => expect(screen.getByText("landed /library")).toBeInTheDocument());
  });

  it("creates an account with a name", async () => {
    const submit = vi
      .spyOn(window.electronAPI, "signInWithEmail")
      .mockResolvedValue({ ok: true, status: SIGNED_IN });
    await signedOutPage();
    fireEvent.click(screen.getByRole("button", { name: "Create account" }));
    expect(screen.getByRole("heading", { name: /create your account/i })).toBeInTheDocument();

    type(/name/i, "Ada");
    type(/email/i, "a@b.com");
    type(/password/i, PASSWORD);
    fireEvent.click(screen.getByRole("button", { name: "Create account" }));

    await waitFor(() =>
      expect(submit).toHaveBeenCalledWith({
        intent: "sign-up",
        name: "Ada",
        email: "a@b.com",
        password: PASSWORD,
      }),
    );
  });

  it.each([
    [{ kind: "invalid-credentials" }, /wrong email or password/i],
    [{ kind: "throttled" }, /too many attempts/i],
    [{ kind: "signup-not-allowed" }, /only accepts invited addresses/i],
    [{ kind: "password-too-short" }, /at least 8 characters/i],
    [{ kind: "invalid-email" }, /invalid email/i],
    [{ kind: "account-exists" }, /already an account/i],
    [{ kind: "network" }, /couldn't reach the server/i],
    [{ kind: "server" }, /server could not complete/i],
  ] as const)("a refused form (%j) says why and keeps what was typed", async (error, copy) => {
    vi.spyOn(window.electronAPI, "signInWithEmail").mockResolvedValue({ ok: false, error });
    await signedOutPage();

    type(/email/i, "a@b.com");
    type(/password/i, PASSWORD);
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(copy);
    expect(screen.getByLabelText("Password")).toHaveValue(PASSWORD);
  });

  it("forgets the password when the browser is used instead, and on leaving the page", async () => {
    vi.spyOn(window.electronAPI, "beginBrowserSignIn").mockResolvedValue({ ok: true });
    await signedOutPage();
    type(/password/i, PASSWORD);

    fireEvent.click(screen.getByRole("button", { name: /continue with google/i }));
    await screen.findByRole("heading", { name: /finish signing in/i });
    fireEvent.click(screen.getByRole("button", { name: /cancel/i }));

    expect(await screen.findByLabelText("Password")).toHaveValue("");
    cleanup();
    await signedOutPage();
    expect(screen.getByLabelText("Password")).toHaveValue("");
  });

  it("offers only what the server offers, with its reset link", async () => {
    vi.spyOn(window.electronAPI, "getSignInOptions").mockResolvedValue({
      google: false,
      emailPassword: true,
      forgotPasswordUrl: "https://web.test/auth/forgot-password",
    });
    vi.spyOn(window.electronAPI, "getAuthStatus").mockResolvedValue({ kind: "signed-out" });
    renderAt();

    const link = await screen.findByRole("link", { name: /forgot password/i });
    expect(link).toHaveAttribute("href", "https://web.test/auth/forgot-password");
    expect(link).toHaveAttribute("target", "_blank");
    expect(screen.queryByRole("button", { name: /google/i })).not.toBeInTheDocument();
  });

  it("without the email form, Create account goes to the browser", async () => {
    vi.spyOn(window.electronAPI, "getSignInOptions").mockResolvedValue({
      google: true,
      emailPassword: false,
      forgotPasswordUrl: null,
    });
    const begin = vi
      .spyOn(window.electronAPI, "beginBrowserSignIn")
      .mockResolvedValue({ ok: true });
    await signedOutPage();
    await waitFor(() => expect(screen.queryByLabelText("Password")).not.toBeInTheDocument());

    fireEvent.click(screen.getByRole("button", { name: "Create account" }));

    await waitFor(() => expect(begin).toHaveBeenCalledWith("sign-up"));
  });

  it("idle -> waiting -> signed in: opens the browser, waits, then returns to the route that opened it", async () => {
    const broadcast = captureBroadcast();
    const begin = vi
      .spyOn(window.electronAPI, "beginBrowserSignIn")
      .mockResolvedValue({ ok: true });
    await signedOutPage("/library");

    fireEvent.click(screen.getByRole("button", { name: /continue with google/i }));

    expect(begin).toHaveBeenCalledWith("sign-in");
    expect(
      await screen.findByRole("heading", { name: /finish signing in in your browser/i }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /open browser again/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /cancel/i })).toBeInTheDocument();

    broadcast.send(SIGNED_IN);
    await waitFor(() => expect(screen.getByText("landed /library")).toBeInTheDocument());
  });

  it("Google from the create-account screen runs with the sign-up intent", async () => {
    const begin = vi
      .spyOn(window.electronAPI, "beginBrowserSignIn")
      .mockResolvedValue({ ok: true });
    await signedOutPage();

    fireEvent.click(screen.getByRole("button", { name: "Create account" }));
    expect(begin).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /continue with google/i }));

    await waitFor(() => expect(begin).toHaveBeenCalledWith("sign-up"));
    await screen.findByRole("heading", { name: /finish signing in/i });
    // "Open browser again" repeats the intent the user chose.
    fireEvent.click(screen.getByRole("button", { name: /open browser again/i }));
    await waitFor(() => expect(begin).toHaveBeenCalledTimes(2));
    expect(begin).toHaveBeenLastCalledWith("sign-up");
  });

  it("falls back to Settings when nothing sent the user here", async () => {
    const broadcast = captureBroadcast();
    vi.spyOn(window.electronAPI, "beginBrowserSignIn").mockResolvedValue({ ok: true });
    await signedOutPage();
    fireEvent.click(screen.getByRole("button", { name: /continue with google/i }));
    await screen.findByRole("heading", { name: /finish signing in/i });

    broadcast.send(SIGNED_IN);

    await waitFor(() => expect(screen.getByText("landed /settings")).toBeInTheDocument());
  });

  it("pasting the code signs in", async () => {
    vi.spyOn(window.electronAPI, "beginBrowserSignIn").mockResolvedValue({ ok: true });
    const submit = vi
      .spyOn(window.electronAPI, "submitSignInCode")
      .mockResolvedValue({ ok: true, status: SIGNED_IN });
    await signedOutPage("/library");
    fireEvent.click(screen.getByRole("button", { name: /continue with google/i }));
    await screen.findByRole("heading", { name: /finish signing in/i });

    const continueButton = screen.getByRole("button", { name: /^continue$/i });
    expect(continueButton).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/code/i), { target: { value: " abc123 " } });
    fireEvent.click(continueButton);

    await waitFor(() => expect(submit).toHaveBeenCalledWith(" abc123 "));
    await waitFor(() => expect(screen.getByText("landed /library")).toBeInTheDocument());
  });

  it.each([
    [{ kind: "invalid-code" }, /invalid, expired or already used/i],
    [{ kind: "state-mismatch" }, /not started from this app/i],
    [{ kind: "network" }, /couldn't reach the server/i],
  ] as const)("a failed code (%j) shows its own message and keeps waiting", async (error, copy) => {
    vi.spyOn(window.electronAPI, "beginBrowserSignIn").mockResolvedValue({ ok: true });
    vi.spyOn(window.electronAPI, "submitSignInCode").mockResolvedValue({ ok: false, error });
    await signedOutPage();
    fireEvent.click(screen.getByRole("button", { name: /continue with google/i }));
    await screen.findByRole("heading", { name: /finish signing in/i });

    fireEvent.change(screen.getByLabelText(/code/i), { target: { value: "bad" } });
    fireEvent.click(screen.getByRole("button", { name: /^continue$/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent(copy);
    expect(screen.getByRole("heading", { name: /finish signing in/i })).toBeInTheDocument();
  });

  it("shows why the browser could not be opened and stays on the first screen", async () => {
    vi.spyOn(window.electronAPI, "beginBrowserSignIn").mockResolvedValue({
      ok: false,
      error: { kind: "not-configured" },
    });
    await signedOutPage();

    fireEvent.click(screen.getByRole("button", { name: /continue with google/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/does not know where to sign in/i);
    expect(screen.queryByRole("heading", { name: /finish signing in/i })).not.toBeInTheDocument();
  });

  it("Cancel stops waiting and tells main, so a late return is ignored", async () => {
    vi.spyOn(window.electronAPI, "beginBrowserSignIn").mockResolvedValue({ ok: true });
    const cancel = vi.spyOn(window.electronAPI, "cancelBrowserSignIn").mockResolvedValue();
    await signedOutPage();
    fireEvent.click(screen.getByRole("button", { name: /continue with google/i }));
    await screen.findByRole("heading", { name: /finish signing in/i });

    fireEvent.click(screen.getByRole("button", { name: /cancel/i }));

    expect(cancel).toHaveBeenCalledOnce();
    expect(
      await screen.findByRole("button", { name: /continue with google/i }),
    ).toBeInTheDocument();
  });

  it("leaves immediately when the user is already signed in", async () => {
    vi.spyOn(window.electronAPI, "getAuthStatus").mockResolvedValue(SIGNED_IN);
    renderAt();
    await waitFor(() => expect(screen.getByText("landed /settings")).toBeInTheDocument());
  });

  it("goes back without signing in", async () => {
    await signedOutPage("/library");
    fireEvent.click(screen.getByRole("button", { name: /back/i }));
    expect(screen.getByText("landed /library")).toBeInTheDocument();
  });
});
