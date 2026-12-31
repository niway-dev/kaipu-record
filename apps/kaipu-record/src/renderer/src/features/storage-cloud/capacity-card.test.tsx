import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { FREE_ENTITLEMENTS } from "@shared/entitlements";
import type { StorageUsage } from "@shared/types/cloud-storage";
import { CapacityCard, type CapacityCardProps } from "./capacity-card";
import type { CapacityView } from "@kaipu/domain/capacity";

const USAGE: StorageUsage = {
  capacityBytes: 1_000_000_000,
  usedBytes: 610_000_000,
  reservedBytes: 130_000_000,
  availableBytes: 260_000_000,
  pendingUploads: 1,
  uploadsEnabled: true,
  cloudUploads: true,
};
const SIGNED_IN: CapacityCardProps["status"] = {
  kind: "signed-in",
  userId: "u1",
  email: "cristian@example.com",
  name: "C",
  entitlements: FREE_ENTITLEMENTS,
};
const NOW = 1_800_000_000_000;

function renderCard(view: CapacityView, overrides: Partial<CapacityCardProps> = {}) {
  const onRefresh = vi.fn();
  render(
    <MemoryRouter>
      <CapacityCard
        status={SIGNED_IN}
        view={view}
        refreshing={false}
        onRefresh={onRefresh}
        onSignOut={() => {}}
        now={NOW}
        {...overrides}
      />
    </MemoryRouter>,
  );
  return { onRefresh };
}

describe("CapacityCard", () => {
  it("shows the account, plan and capacity", () => {
    renderCard({ kind: "usage", usage: USAGE, staleSince: null, suspended: false });
    expect(screen.getByText("cristian@example.com")).toBeInTheDocument();
    expect(screen.getByText("Plan Free · 1 GB")).toBeInTheDocument();
  });

  it("draws used, reserved and available with an accessible summary", () => {
    renderCard({ kind: "usage", usage: USAGE, staleSince: null, suspended: false });
    expect(
      screen.getByRole("img", { name: "610 MB used and 130 MB reserved of 1 GB" }),
    ).toBeInTheDocument();
    expect(screen.getByText("260 MB")).toBeInTheDocument();
    expect(screen.getByText("Up to 1 GB per video.")).toBeInTheDocument();
  });

  it("shows a skeleton and no figures while loading", () => {
    renderCard({ kind: "loading" });
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
    // The plan's capacity (from entitlements) is known; no usage figure is shown yet.
    const planLabel = "Plan Free · 250 MB";
    expect(screen.getByText(planLabel)).toBeInTheDocument();
    expect(screen.queryAllByText(/MB/).filter((el) => el.textContent !== planLabel)).toEqual([]);
    expect(screen.getByText(/checking your cloud space/i)).toBeInTheDocument();
  });

  it("marks stale figures with their age and offers a refresh", () => {
    const { onRefresh } = renderCard({
      kind: "usage",
      usage: USAGE,
      staleSince: NOW - 3 * 60 * 60 * 1000,
      suspended: false,
    });
    expect(screen.getByText("Not up to date")).toBeInTheDocument();
    expect(screen.getByText(/last checked 3 h ago/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /refresh/i }));
    expect(onRefresh).toHaveBeenCalledOnce();
  });

  it("shows a recoverable error with retry — never 0 GB", () => {
    const { onRefresh } = renderCard({ kind: "error" });
    expect(screen.getByText(/couldn't load your cloud space/i)).toBeInTheDocument();
    expect(screen.queryByText(/0 B|0 GB/)).not.toBeInTheDocument();
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(onRefresh).toHaveBeenCalledOnce();
  });

  it("asks to sign in again when the session expired", () => {
    renderCard({ kind: "session-expired" });
    expect(screen.getByText(/your session expired/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /sign in again/i })).toBeInTheDocument();
  });

  it("says cloud storage is not offered yet on a server without the endpoint, without retry", () => {
    renderCard({ kind: "not-available" });
    expect(screen.getByText(/cloud storage isn't available yet/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Retry" })).not.toBeInTheDocument();
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
  });

  it("asks to verify the email when the account has no cloud access", () => {
    renderCard({ kind: "beta-unavailable" });
    expect(screen.getByText(/verify your email to use cloud/i)).toBeInTheDocument();
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
  });

  it("lets an unverified account resend the verification email, then disables the button", async () => {
    const resend = vi
      .spyOn(window.electronAPI, "resendVerificationEmail")
      .mockResolvedValue({ ok: true, sentAt: NOW });
    renderCard({ kind: "beta-unavailable" });
    const button = screen.getByRole("button", { name: /resend verification email/i });
    fireEvent.click(button);
    expect(resend).toHaveBeenCalledTimes(1);
    expect(await screen.findByText(/verification email sent/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /resend verification email/i })).toBeDisabled();
  });

  it("offers no refresh until a verification email has actually been sent", () => {
    renderCard({ kind: "beta-unavailable" });
    expect(screen.queryByRole("button", { name: /refresh/i })).not.toBeInTheDocument();
  });

  it("offers refresh once the email is out", async () => {
    vi.spyOn(window.electronAPI, "resendVerificationEmail").mockResolvedValue({
      ok: true,
      sentAt: NOW,
    });
    renderCard({ kind: "beta-unavailable" });
    fireEvent.click(screen.getByRole("button", { name: /resend verification email/i }));
    expect(await screen.findByRole("button", { name: /refresh/i })).toBeInTheDocument();
  });

  // The bug this fixes: the card is remounted on every visit to the cloud screen, so a send
  // remembered only in component state was forgotten as soon as the user navigated away.
  it("remembers a send from a previous mount, because it comes from the persisted status", () => {
    renderCard(
      { kind: "beta-unavailable" },
      { status: { ...SIGNED_IN, verificationEmailSentAt: NOW - 1_000 } },
    );
    expect(screen.getByText(/verification email sent/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /refresh/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /resend verification email/i })).toBeDisabled();
  });

  it("re-enables resend once the cooldown has passed, but keeps refresh available", () => {
    renderCard(
      { kind: "beta-unavailable" },
      { status: { ...SIGNED_IN, verificationEmailSentAt: NOW - 10 * 60_000 } },
    );
    expect(screen.getByRole("button", { name: /resend verification email/i })).toBeEnabled();
    expect(screen.getByRole("button", { name: /refresh/i })).toBeInTheDocument();
  });

  it("says so when the send fails, keeps resend usable and offers no refresh", async () => {
    vi.spyOn(window.electronAPI, "resendVerificationEmail").mockResolvedValue({ ok: false });
    renderCard({ kind: "beta-unavailable" });
    fireEvent.click(screen.getByRole("button", { name: /resend verification email/i }));

    expect(await screen.findByText(/could not be sent/i)).toBeInTheDocument();
    // A failed send must not look identical to never having pressed the button.
    expect(screen.queryByText(/verification email sent/i)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /resend verification email/i })).toBeEnabled();
    expect(screen.queryByRole("button", { name: /refresh/i })).not.toBeInTheDocument();
  });

  it("keeps the figures and adds a notice when uploads are suspended", () => {
    renderCard({ kind: "usage", usage: USAGE, staleSince: null, suspended: true });
    expect(screen.getByRole("img")).toBeInTheDocument();
    expect(screen.getByText(/uploads are paused/i)).toBeInTheDocument();
  });

  it("with no cap, shows the space used and nothing that implies a limit", () => {
    const usage: StorageUsage = { ...USAGE, capacityBytes: null, availableBytes: null };
    renderCard({ kind: "usage", usage, staleSince: null, suspended: false });
    // The plan's name alone: no capacity to put beside it.
    expect(screen.getByText("Free")).toBeInTheDocument();
    expect(screen.getByText("610 MB")).toBeInTheDocument();
    expect(screen.getByText("130 MB")).toBeInTheDocument();
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
    expect(screen.queryByText("Available")).not.toBeInTheDocument();
    expect(screen.queryByText(/250 MB/)).not.toBeInTheDocument();
    expect(screen.getByText("Up to 1 GB per video.")).toBeInTheDocument();
  });

  it("names no capacity while loading when the entitlements say there is no cap", () => {
    renderCard(
      { kind: "loading" },
      {
        status: {
          ...SIGNED_IN,
          entitlements: {
            ...FREE_ENTITLEMENTS,
            features: { ...FREE_ENTITLEMENTS.features, cloudStorageBytes: null },
          },
        },
      },
    );
    // The plan's name alone: no capacity to put beside it.
    expect(screen.getByText("Free")).toBeInTheDocument();
    expect(screen.queryByText(/250 MB/)).not.toBeInTheDocument();
  });

  it("uses the last known email for an unverified session", () => {
    renderCard(
      { kind: "loading" },
      {
        status: {
          kind: "unknown",
          lastKnownEmail: "old@example.com",
          entitlements: FREE_ENTITLEMENTS,
        },
      },
    );
    expect(screen.getByText("old@example.com")).toBeInTheDocument();
    expect(screen.getByText(/couldn't verify your session/i)).toBeInTheDocument();
  });
});
