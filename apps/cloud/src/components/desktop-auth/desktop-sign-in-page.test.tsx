import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { renderWithProviders } from "@/test/render";
import type { AuthSession } from "@/lib/types";

const mocks = vi.hoisted(() => ({
  push: vi.fn(),
  invalidate: vi.fn(async () => undefined),
  transferUser: vi.fn(),
  signOut: vi.fn(async () => ({})),
  formProps: vi.fn(),
}));

vi.mock("@tanstack/react-router", () => ({
  useRouter: () => ({ invalidate: mocks.invalidate, history: { push: mocks.push } }),
  Link: ({ to, search, children }: { to: string; search?: object; children: React.ReactNode }) => (
    <a href={`${to}${search ? `?${new URLSearchParams(search as Record<string, string>)}` : ""}`}>
      {children}
    </a>
  ),
}));
vi.mock("@/lib/auth-client", () => ({ authClient: { signOut: mocks.signOut } }));
vi.mock("@/lib/desktop-auth-client", () => ({
  desktopAuthClient: { electron: { transferUser: mocks.transferUser } },
}));
vi.mock("@/components/auth/auth-panel", () => ({
  AuthPanel: (props: { mode: string }) => {
    mocks.formProps(props);
    return <div>{props.mode} panel</div>;
  },
}));

import { DesktopSignInPage } from "./desktop-sign-in-page";

const query = {
  client_id: "kaipu-desktop",
  state: "Ab12Cd34Ef56Gh78",
  code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
};
const search = `client_id=kaipu-desktop&state=Ab12Cd34Ef56Gh78&code_challenge=${query.code_challenge}`;
const session = {
  user: { name: "Ada Lovelace", email: "ada@example.com" },
  session: {},
} as unknown as AuthSession;

beforeEach(() => {
  mocks.push.mockReset();
  mocks.invalidate.mockClear();
  mocks.signOut.mockClear();
  mocks.formProps.mockReset();
  mocks.transferUser.mockReset().mockResolvedValue({ data: {}, error: null });
});
afterEach(cleanup);

describe("DesktopSignInPage", () => {
  it("asks to start from the app when the query is missing", () => {
    renderWithProviders(<DesktopSignInPage query={null} session={session} />);
    expect(screen.getByRole("heading", { name: "Open sign-in from the Kaipu app" })).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("shows the shared sign-in page with the query", () => {
    renderWithProviders(<DesktopSignInPage query={query} session={null} />);
    expect(screen.getByText("sign-in panel")).toBeTruthy();
    expect(mocks.formProps).toHaveBeenCalledWith(
      expect.objectContaining({ mode: "sign-in", desktop: query }),
    );
  });

  it("opens on the sign-up tab when the app asked for it, still carrying the query", () => {
    renderWithProviders(<DesktopSignInPage query={query} session={null} intent="sign-up" />);
    expect(screen.getByText("sign-up panel")).toBeTruthy();
    expect(mocks.formProps).toHaveBeenCalledWith(
      expect.objectContaining({ mode: "sign-up", desktop: query }),
    );
  });

  it("hands a failed Google round trip to the page, which maps it to copy", () => {
    renderWithProviders(
      <DesktopSignInPage query={query} session={null} oauthError="access_denied" />,
    );
    expect(mocks.formProps).toHaveBeenCalledWith(
      expect.objectContaining({ oauthError: "access_denied" }),
    );
  });

  it("asks a signed-in visitor to confirm the account, under the waiting banner", () => {
    renderWithProviders(<DesktopSignInPage query={query} session={session} />);
    expect(
      screen.getByRole("heading", { name: "Sign in to Kaipu on this computer?" }),
    ).toBeTruthy();
    expect(screen.getByText("ada@example.com")).toBeTruthy();
    expect(screen.getByText(/^Kaipu Record( for \w+)? is waiting$/)).toBeTruthy();
    expect(screen.queryByText("sign-in panel")).toBeNull();
  });

  it("Continue as transfers the user with the query and goes to the done page", async () => {
    renderWithProviders(<DesktopSignInPage query={query} session={session} />);
    fireEvent.click(screen.getByRole("button", { name: "Continue as Ada Lovelace" }));
    await waitFor(() => expect(mocks.push).toHaveBeenCalledWith(`/auth/desktop/done?${search}`));
    expect(mocks.transferUser).toHaveBeenCalledWith({ fetchOptions: { query } });
  });

  it("keeps the port on the way to the done page and away from the auth API", async () => {
    renderWithProviders(
      <DesktopSignInPage query={{ ...query, port: "43117" }} session={session} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Continue as Ada Lovelace" }));
    await waitFor(() =>
      expect(mocks.push).toHaveBeenCalledWith(`/auth/desktop/done?${search}&port=43117`),
    );
    expect(mocks.transferUser).toHaveBeenCalledWith({ fetchOptions: { query } });
  });

  it("hands nothing over until the visitor clicks", async () => {
    renderWithProviders(<DesktopSignInPage query={query} session={session} />);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(mocks.transferUser).not.toHaveBeenCalled();
    expect(mocks.push).not.toHaveBeenCalled();
  });

  it("stays on the page with an error when the transfer fails", async () => {
    mocks.transferUser.mockResolvedValue({ data: null, error: { status: 400 } });
    renderWithProviders(<DesktopSignInPage query={query} session={session} />);
    fireEvent.click(screen.getByRole("button", { name: "Continue as Ada Lovelace" }));
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(mocks.push).not.toHaveBeenCalled();
  });

  it("Use another account signs out and reloads the session without leaving the page", async () => {
    renderWithProviders(<DesktopSignInPage query={query} session={session} />);
    fireEvent.click(screen.getByRole("button", { name: "Use another account" }));
    await waitFor(() => expect(mocks.invalidate).toHaveBeenCalled());
    expect(mocks.signOut).toHaveBeenCalled();
    expect(mocks.push).not.toHaveBeenCalled();
  });

  it("renders the Spanish copy", () => {
    renderWithProviders(<DesktopSignInPage query={query} session={session} />, "es");
    expect(screen.getByRole("button", { name: "Usar otra cuenta" })).toBeTruthy();
  });
});
