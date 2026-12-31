import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { renderWithProviders } from "@/test/render";
import { envelope, orpcError, USER_VERIFIED } from "@/test/fixtures/account";

const auth = vi.hoisted(() => ({ signIn: { email: vi.fn() }, signOut: vi.fn() }));
vi.mock("@/lib/auth-client", () => ({ authClient: auth }));
vi.mock("@/components/shell/account-controls", () => ({ AccountControls: () => null }));

const api = vi.hoisted(() => ({
  deletionStatus: vi.fn(),
  requestDeletion: vi.fn(),
  restore: vi.fn(),
}));
vi.mock("@/lib/api-client", () => ({ client: { account: api } }));

import { DangerZone } from "./danger-zone";
import { DeletionGate } from "./deletion-gate";

const SCHEDULED = {
  status: "scheduled",
  requestedAt: "2026-10-11T12:00:00.000Z",
  scheduledAt: "2026-10-18T12:00:00.000Z",
};

beforeEach(() => {
  auth.signIn.email.mockReset().mockResolvedValue({ data: {}, error: null });
  auth.signOut.mockReset().mockResolvedValue({ data: {}, error: null });
  api.deletionStatus.mockReset().mockResolvedValue({ data: SCHEDULED, error: null });
  api.requestDeletion.mockReset().mockResolvedValue({ data: SCHEDULED, error: null });
  api.restore.mockReset();
});
afterEach(cleanup);

function fillDialog(password?: string) {
  fireEvent.click(screen.getByRole("button", { name: "Delete account" }));
  fireEvent.change(screen.getByLabelText(`Type ${USER_VERIFIED.email} to confirm`), {
    target: { value: USER_VERIFIED.email },
  });
  if (password !== undefined) {
    fireEvent.change(screen.getByLabelText("Your password"), { target: { value: password } });
  }
}

const confirm = () => screen.getByRole("button", { name: "Delete my account" });

describe("DangerZone", () => {
  it("needs the exact email and a password before it can be confirmed", () => {
    renderWithProviders(<DangerZone email={USER_VERIFIED.email} hasPassword />);
    fillDialog();
    expect((confirm() as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Your password"), { target: { value: "pw" } });
    expect((confirm() as HTMLButtonElement).disabled).toBe(false);
  });

  it("schedules the deletion, signs out and says when it happens", async () => {
    renderWithProviders(<DangerZone email={USER_VERIFIED.email} hasPassword />);
    fillDialog("pw");
    fireEvent.click(confirm());
    expect(await screen.findByText("Deletion scheduled for October 18, 2026")).toBeTruthy();
    expect(auth.signIn.email).toHaveBeenCalledWith({ email: USER_VERIFIED.email, password: "pw" });
    expect(auth.signOut).toHaveBeenCalled();
    expect(screen.getByRole("link", { name: "Sign in again" }).getAttribute("href")).toBe(
      "/auth/login?redirect=%2Faccount",
    );
  });

  it("asks for nothing to be deleted when the password is wrong", async () => {
    auth.signIn.email.mockResolvedValue({ data: null, error: { status: 401 } });
    renderWithProviders(<DangerZone email={USER_VERIFIED.email} hasPassword />);
    fillDialog("nope");
    fireEvent.click(confirm());
    expect(await screen.findByText("Wrong password.")).toBeTruthy();
    expect(api.requestDeletion).not.toHaveBeenCalled();
  });

  it("asks an account without a password to sign in again when its session is old", async () => {
    api.requestDeletion.mockRejectedValue(
      Object.assign(orpcError(403), { data: { kind: "session-not-fresh" } }),
    );
    renderWithProviders(<DangerZone email={USER_VERIFIED.email} hasPassword={false} />);
    fillDialog();
    fireEvent.click(confirm());
    const link = await screen.findByRole("link", { name: "Sign in again" });
    expect(auth.signIn.email).not.toHaveBeenCalled();

    // Signed out first: the sign-in page would send a live session straight back here.
    const assign = vi.fn();
    vi.stubGlobal("location", { assign });
    fireEvent.click(link);
    await waitFor(() => expect(assign).toHaveBeenCalledWith("/auth/login?redirect=%2Faccount"));
    expect(auth.signOut).toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});

describe("DeletionGate", () => {
  const gate = (
    <DeletionGate>
      <p>the page</p>
    </DeletionGate>
  );

  it("mounts nothing until the status is known", () => {
    api.deletionStatus.mockReturnValue(new Promise(() => undefined));
    renderWithProviders(gate);
    expect(screen.queryByText("the page")).toBeNull();
  });

  it("shows the page of an active account", async () => {
    api.deletionStatus.mockResolvedValue(envelope({ status: "active" }));
    renderWithProviders(gate);
    expect(await screen.findByText("the page")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Restore" })).toBeNull();
  });

  it("replaces the page while deletion is scheduled, and restores it", async () => {
    renderWithProviders(gate);
    const restore = await screen.findByRole("button", { name: "Restore" });
    expect(screen.queryByText("the page")).toBeNull();
    api.restore.mockResolvedValue(envelope({ status: "active" }));
    api.deletionStatus.mockResolvedValue(envelope({ status: "active" }));
    fireEvent.click(restore);
    expect(await screen.findByText("the page")).toBeTruthy();
    expect(api.restore).toHaveBeenCalled();
  });
});
