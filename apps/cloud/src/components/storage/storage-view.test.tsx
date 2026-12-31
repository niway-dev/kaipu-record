import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { renderWithProviders } from "@/test/render";
import {
  ENTITLEMENTS_FREE,
  ENTITLEMENTS_PRO_UNTIL,
  STORAGE,
  envelope,
  orpcError,
} from "@/test/fixtures/account";
import { accountKeys } from "@/hooks/use-account";

const mocks = vi.hoisted(() => ({ storage: vi.fn(), entitlements: vi.fn() }));
vi.mock("@/lib/api-client", () => ({
  client: { me: { storage: mocks.storage, entitlements: mocks.entitlements } },
}));

import { StoragePage } from "./storage-page";

beforeEach(() => {
  mocks.storage.mockReset();
  mocks.entitlements.mockReset();
  mocks.entitlements.mockResolvedValue(envelope(ENTITLEMENTS_FREE));
});
afterEach(cleanup);

const bar = () => screen.getByRole("img");
const noZeroUsage = () => expect(screen.queryByText("0 B")).toBeNull();

describe("StoragePage", () => {
  it("shows a loading state with no numbers while the first answer is in flight", () => {
    mocks.storage.mockReturnValue(new Promise(() => undefined));
    const { container } = renderWithProviders(<StoragePage />);
    expect(container.querySelector("[aria-busy='true']")).not.toBeNull();
    expect(screen.getByText("Checking your cloud space…")).toBeTruthy();
    noZeroUsage();
  });

  it("shows the server's exact numbers, the plan line and the in-progress label", async () => {
    mocks.storage.mockResolvedValue(envelope(STORAGE.usage));
    renderWithProviders(<StoragePage />);
    expect(await screen.findByText("610 MB")).toBeTruthy();
    expect(screen.getByText("130 MB")).toBeTruthy();
    expect(screen.getByText("260 MB")).toBeTruthy();
    expect(screen.getByText("Plan Free · 1 GB")).toBeTruthy();
    expect(screen.getByText("In progress")).toBeTruthy();
    expect(screen.getByText("Reserved by uploads")).toBeTruthy();
    expect(screen.getByText("1 upload in progress")).toBeTruthy();
    expect(screen.getByText("Up to 1 GB per video.")).toBeTruthy();
    expect(bar().getAttribute("aria-label")).toBe("610 MB used and 130 MB reserved of 1 GB");
    expect(screen.queryByText("Not up to date")).toBeNull();
  });

  it("names the plan end date when the plan has one", async () => {
    mocks.storage.mockResolvedValue(envelope({ ...STORAGE.usage, capacityBytes: 25_000_000_000 }));
    mocks.entitlements.mockResolvedValue(envelope(ENTITLEMENTS_PRO_UNTIL));
    renderWithProviders(<StoragePage />);
    expect(await screen.findByText(/Plan Pro · 25 GB · until Jan 15, 2027/)).toBeTruthy();
  });

  it("promotes no cloud access to its own state instead of drawing a bar", async () => {
    mocks.storage.mockResolvedValue(envelope(STORAGE.betaUnavailable));
    renderWithProviders(<StoragePage />);
    expect(await screen.findByText("Verify your email to use cloud")).toBeTruthy();
    expect(screen.queryByRole("img")).toBeNull();
  });

  it("keeps the numbers and adds a notice while uploads are suspended", async () => {
    mocks.storage.mockResolvedValue(envelope(STORAGE.suspended));
    renderWithProviders(<StoragePage />);
    expect(await screen.findByText("Uploads are paused right now")).toBeTruthy();
    expect(screen.getByText("610 MB")).toBeTruthy();
  });

  it("says cloud is not available on a 404, without numbers", async () => {
    mocks.storage.mockRejectedValue(orpcError(404));
    renderWithProviders(<StoragePage />);
    expect(await screen.findByText("Cloud storage isn't available yet")).toBeTruthy();
    expect(screen.queryByRole("img")).toBeNull();
    noZeroUsage();
  });

  it("asks to sign in again on a 401, returning to the storage page", async () => {
    mocks.storage.mockRejectedValue(orpcError(401));
    renderWithProviders(<StoragePage />);
    const link = await screen.findByRole("link", { name: "Sign in again" });
    expect(link.getAttribute("href")).toBe("/auth/login?redirect=%2Faccount%2Fstorage");
    noZeroUsage();
  });

  it("shows an error with Retry on a 500, never zeros, and recovers on retry", async () => {
    mocks.storage.mockRejectedValue(orpcError(500));
    renderWithProviders(<StoragePage />);
    expect(await screen.findByText("Couldn't load your cloud space")).toBeTruthy();
    noZeroUsage();
    expect(screen.queryByRole("img")).toBeNull();

    mocks.storage.mockResolvedValue(envelope(STORAGE.usage));
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("610 MB")).toBeTruthy();
  });

  it("treats an empty answer as a fault, not as zero usage", async () => {
    mocks.storage.mockResolvedValue({ data: null, error: { message: "bad" } });
    renderWithProviders(<StoragePage />);
    expect(await screen.findByText("Couldn't load your cloud space")).toBeTruthy();
    noZeroUsage();
  });

  it("keeps the last numbers, marked not up to date, when a refetch fails", async () => {
    mocks.storage.mockResolvedValue(envelope(STORAGE.usage));
    const { queryClient } = renderWithProviders(<StoragePage />);
    expect(await screen.findByText("610 MB")).toBeTruthy();

    mocks.storage.mockRejectedValue(orpcError(500));
    await act(async () => {
      await queryClient.refetchQueries({ queryKey: accountKeys.storage() });
    });
    await waitFor(() => expect(screen.getByText("Not up to date")).toBeTruthy());
    expect(screen.getByText("610 MB")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Refresh" })).toBeTruthy();
  });

  it("warns when over quota: available is the server's 0 B and the bar is clamped", async () => {
    mocks.storage.mockResolvedValue(envelope(STORAGE.overQuota));
    renderWithProviders(<StoragePage />);
    expect(await screen.findByText("You're using more than your plan includes")).toBeTruthy();
    expect(screen.getByText("0 B")).toBeTruthy();
    expect(screen.getByText("1.4 GB")).toBeTruthy();
    const used = bar().querySelector<HTMLElement>("[data-segment='used']");
    expect(used?.style.width).toBe("100%");
    expect(bar().querySelector<HTMLElement>("[data-segment='reserved']")?.style.width).toBe("0%");
    expect(bar().getAttribute("data-over-quota")).toBe("true");
    expect(screen.queryByText("Almost full")).toBeNull();
  });

  it("shows a passive almost-full notice from 90%, and not before", async () => {
    mocks.storage.mockResolvedValue(envelope(STORAGE.almostFull));
    const { unmount } = renderWithProviders(<StoragePage />);
    expect(await screen.findByText("Almost full")).toBeTruthy();
    unmount();

    mocks.storage.mockResolvedValue(envelope(STORAGE.usage));
    renderWithProviders(<StoragePage />);
    await screen.findByText("610 MB");
    expect(screen.queryByText("Almost full")).toBeNull();
  });

  it("shows only the used space on a server with no cap", async () => {
    mocks.storage.mockResolvedValue(envelope(STORAGE.noCap));
    const { container } = renderWithProviders(<StoragePage />);
    expect(await screen.findByText("610 MB")).toBeTruthy();
    expect(screen.getByText("Used")).toBeTruthy();
    expect(screen.queryByRole("img")).toBeNull();
    expect(screen.queryByText("Available")).toBeNull();
    expect(screen.queryByText(/Plan /)).toBeNull();
    expect(container.textContent).not.toMatch(/—|%|upgrade|more than your plan|Almost full/i);
  });

  it("treats a cap of zero as a real cap", async () => {
    mocks.storage.mockResolvedValue(envelope(STORAGE.zeroCap));
    renderWithProviders(<StoragePage />);
    expect(await screen.findByText("Plan Free · 0 B")).toBeTruthy();
    expect(screen.getByText("Available")).toBeTruthy();
    expect(bar().getAttribute("aria-label")).toBe("0 B used and 0 B reserved of 0 B");
  });

  it("says uploads are not set up on a server with no bucket, and still shows the space", async () => {
    mocks.storage.mockResolvedValue(envelope(STORAGE.noCap));
    renderWithProviders(<StoragePage />, "en", {
      capabilities: { cloudUploads: false, workspaceDirectory: true },
    });
    expect(screen.getByText("Uploads aren't set up on this server")).toBeTruthy();
    expect(await screen.findByText("610 MB")).toBeTruthy();
  });

  it("formats bytes with the locale's decimal separator in Spanish", async () => {
    mocks.storage.mockResolvedValue(envelope({ ...STORAGE.usage, usedBytes: 1_300_000 }));
    renderWithProviders(<StoragePage />, "es");
    expect(await screen.findByText("1,3 MB")).toBeTruthy();
  });
});
