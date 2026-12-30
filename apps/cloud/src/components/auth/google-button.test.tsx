import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { renderWithProviders } from "@/test/render";

const social = vi.hoisted(() => vi.fn());
vi.mock("@/lib/auth-client", () => ({ authClient: { signIn: { social } } }));

import { GoogleButton } from "./google-button";

beforeEach(() => {
  social.mockReset();
  // A real redirect never resolves from the page's point of view.
  social.mockImplementation(() => new Promise(() => {}));
});
afterEach(cleanup);

describe("GoogleButton", () => {
  it("starts the Google redirect and lands on the video list by default", async () => {
    renderWithProviders(<GoogleButton mode="sign-in" />);
    fireEvent.click(screen.getByRole("button", { name: "Continue with Google" }));

    expect(social).toHaveBeenCalledWith({
      provider: "google",
      callbackURL: "/videos",
      newUserCallbackURL: "/videos",
      errorCallbackURL: "/auth/login",
    });
    const button = await screen.findByRole("button", { name: "Waiting for Google…" });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    expect(button.getAttribute("aria-busy")).toBe("true");
  });

  it("honours a same-origin redirect and ignores an off-site one", () => {
    renderWithProviders(<GoogleButton mode="sign-in" redirectTo="/videos/profile" />);
    fireEvent.click(screen.getByRole("button", { name: "Continue with Google" }));
    expect(social).toHaveBeenLastCalledWith(
      expect.objectContaining({ callbackURL: "/videos/profile" }),
    );
    cleanup();

    renderWithProviders(<GoogleButton mode="sign-in" redirectTo="https://evil.example" />);
    fireEvent.click(screen.getByRole("button", { name: "Continue with Google" }));
    expect(social).toHaveBeenLastCalledWith(expect.objectContaining({ callbackURL: "/videos" }));
  });

  it("on the desktop pages, carries the app's query and returns to them (NIW2-471)", () => {
    const desktop = {
      client_id: "kaipu-desktop",
      state: "Ab12Cd34Ef56Gh78",
      code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
    };
    const search = `client_id=kaipu-desktop&state=Ab12Cd34Ef56Gh78&code_challenge=${desktop.code_challenge}`;
    renderWithProviders(
      <GoogleButton mode="sign-in" desktop={desktop} redirectTo="/videos/profile" />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Continue with Google" }));
    expect(social).toHaveBeenCalledWith({
      provider: "google",
      callbackURL: `/auth/desktop/done?${search}`,
      newUserCallbackURL: `/auth/desktop/done?${search}`,
      errorCallbackURL: `/auth/desktop?${search}`,
      fetchOptions: { query: desktop },
    });
  });

  it.each([
    ["sign-in", undefined, "/auth/login"],
    ["sign-in", "/videos/profile", "/auth/login?redirect=%2Fvideos%2Fprofile"],
    ["sign-up", undefined, "/auth/signup"],
    ["sign-up", "/videos/profile", "/auth/signup?redirect=%2Fvideos%2Fprofile"],
    ["sign-up", "https://evil.example", "/auth/signup"],
  ] as const)("a failed %s with redirect %s comes back to %s", (mode, redirectTo, expected) => {
    renderWithProviders(<GoogleButton mode={mode} redirectTo={redirectTo} />);
    fireEvent.click(screen.getByRole("button", { name: /with Google/ }));
    expect(social).toHaveBeenCalledWith(expect.objectContaining({ errorCallbackURL: expected }));
  });

  it("a failed desktop sign-up comes back to the desktop sign-up tab", () => {
    const desktop = { client_id: "kaipu-desktop", state: "12345678", code_challenge: "abc" };
    renderWithProviders(<GoogleButton mode="sign-up" desktop={desktop} />);
    fireEvent.click(screen.getByRole("button", { name: "Sign up with Google" }));
    expect(social).toHaveBeenCalledWith(
      expect.objectContaining({
        errorCallbackURL:
          "/auth/desktop?client_id=kaipu-desktop&state=12345678&code_challenge=abc&intent=sign-up",
      }),
    );
  });

  it("re-enables the button when the request fails before leaving the page", async () => {
    social.mockResolvedValue({ data: null, error: { message: "nope" } });
    renderWithProviders(<GoogleButton mode="sign-in" />);
    fireEvent.click(screen.getByRole("button", { name: "Continue with Google" }));
    await waitFor(() =>
      expect(
        (screen.getByRole("button", { name: "Continue with Google" }) as HTMLButtonElement)
          .disabled,
      ).toBe(false),
    );
  });

  const button = (name = "Continue with Google") =>
    screen.getByRole("button", { name }) as HTMLButtonElement;

  it("frees the button and says why when the server gives no answer", async () => {
    social.mockRejectedValue(new TypeError("Failed to fetch"));
    renderWithProviders(<GoogleButton mode="sign-in" />);
    fireEvent.click(button());
    expect(
      await screen.findByText("Couldn't reach the server — check your connection."),
    ).toBeTruthy();
    expect(button().disabled).toBe(false);
  });

  it("is usable again after Back from Google restores the page", async () => {
    renderWithProviders(<GoogleButton mode="sign-in" />);
    fireEvent.click(button());
    const restore = (persisted: boolean) =>
      fireEvent(window, Object.assign(new Event("pageshow"), { persisted }));

    restore(false);
    expect(button("Waiting for Google…").disabled).toBe(true);
    restore(true);
    expect(button().disabled).toBe(false);
  });

  it("says Google is unavailable when the server has no Google provider", async () => {
    social.mockResolvedValue({
      data: null,
      error: { code: "PROVIDER_NOT_FOUND", status: 404, message: "Provider not found" },
    });
    renderWithProviders(<GoogleButton mode="sign-in" />);
    fireEvent.click(screen.getByRole("button", { name: "Continue with Google" }));
    expect(
      await screen.findByText(
        "Google sign-in isn't available right now. Use your email and password.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/Provider not found/)).toBeNull();
    cleanup();

    renderWithProviders(<GoogleButton mode="sign-in" />, "es");
    fireEvent.click(screen.getByRole("button", { name: "Continuar con Google" }));
    expect(
      await screen.findByText(
        "El inicio de sesión con Google no está disponible ahora. Usa tu correo y contraseña.",
      ),
    ).toBeTruthy();
  });

  it("reads Sign up with Google on the sign-up tab, and marks itself recommended", () => {
    renderWithProviders(<GoogleButton mode="sign-up" />);
    const button = screen.getByRole("button", { name: "Sign up with Google" });
    // The tag is decoration: it is in the button but not in its accessible name.
    expect(button.textContent).toContain("Recommended");
  });

  it("speaks Spanish in the es locale", () => {
    renderWithProviders(<GoogleButton mode="sign-in" />, "es");
    expect(screen.getByRole("button", { name: "Continuar con Google" })).toBeTruthy();
  });
});
