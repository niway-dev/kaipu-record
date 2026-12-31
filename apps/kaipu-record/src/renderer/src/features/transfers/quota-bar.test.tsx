import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import type { CapacityView } from "@kaipu/domain/capacity";
import type { StorageUsage } from "@shared/types/cloud-storage";
import { QuotaBar, quotaLevel } from "./quota-bar";

const USAGE: StorageUsage = {
  capacityBytes: 250_000_000,
  usedBytes: 100_000_000,
  reservedBytes: 0,
  availableBytes: 150_000_000,
  pendingUploads: 0,
  uploadsEnabled: true,
  cloudUploads: true,
};

function usageView(overrides: Partial<StorageUsage> = {}): CapacityView {
  const usage = { ...USAGE, ...overrides };
  return { kind: "usage", usage, staleSince: null, suspended: !usage.uploadsEnabled };
}

function renderBar(view: CapacityView) {
  const onRefresh = vi.fn();
  const onSignIn = vi.fn();
  render(<QuotaBar view={view} refreshing={false} onRefresh={onRefresh} onSignIn={onSignIn} />);
  return { onRefresh, onSignIn };
}

describe("quotaLevel", () => {
  it("is normal below 75 %, a subtle notice at 75 % and prominent at 90 %", () => {
    expect(quotaLevel({ ...USAGE, usedBytes: 187_499_999, reservedBytes: 0 }).level).toBe("normal");
    expect(quotaLevel({ ...USAGE, usedBytes: 187_500_000, reservedBytes: 0 }).level).toBe("notice");
    expect(quotaLevel({ ...USAGE, usedBytes: 224_999_999, reservedBytes: 0 }).level).toBe("notice");
    expect(quotaLevel({ ...USAGE, usedBytes: 225_000_000, reservedBytes: 0 }).level).toBe(
      "prominent",
    );
    expect(quotaLevel({ ...USAGE, usedBytes: 300_000_000, reservedBytes: 0 }).level).toBe(
      "prominent",
    );
  });
});

describe("QuotaBar with no cap", () => {
  const uncapped = { capacityBytes: null, availableBytes: null, usedBytes: 900_000_000_000 };

  it("shows the used space alone: no bar, percentage or full state", () => {
    renderBar(usageView(uncapped));
    expect(screen.getByText("900 GB used")).toBeInTheDocument();
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(screen.queryByText(/%|almost full| of /i)).not.toBeInTheDocument();
    expect(screen.getByRole("group", { name: "Cloud space" })).toHaveAttribute(
      "data-state",
      "noCap",
    );
  });

  it("still says that uploads are paused", () => {
    renderBar(usageView({ ...uncapped, uploadsEnabled: false }));
    expect(screen.getByRole("status")).toHaveTextContent("Uploads are paused right now");
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
  });

  it("is unknown, not uncapped, when the answer was invalid", () => {
    renderBar({ kind: "error" });
    expect(screen.getByText("Couldn't load cloud space")).toBeInTheDocument();
    expect(screen.queryByText(/used$/)).not.toBeInTheDocument();
  });
});

describe("QuotaBar", () => {
  it("shows the compact bar and usage below 75 % without a notice", () => {
    renderBar(usageView({ usedBytes: 100_000_000 }));
    expect(
      screen.getByRole("img", { name: "100 MB used and 0 B reserved of 250 MB" }),
    ).toBeInTheDocument();
    expect(screen.getByText("100 MB of 250 MB used")).toBeInTheDocument();
    expect(screen.queryByText(/of your cloud space/i)).toBeNull();
    expect(screen.queryByText(/almost full/i)).toBeNull();
  });

  it("adds a subtle notice at 75 %", () => {
    const { container } = render(
      <QuotaBar
        view={usageView({ usedBytes: 180_000_000, reservedBytes: 7_500_000 })}
        refreshing={false}
        onRefresh={() => {}}
        onSignIn={() => {}}
      />,
    );
    expect(container.querySelector("[data-state]")).toHaveAttribute("data-state", "warning75");
    expect(container.querySelector("[data-level]")).toHaveAttribute("data-level", "notice");
    expect(screen.getByRole("status")).toHaveTextContent("You've used 75% of your cloud space.");
    expect(screen.queryByText(/almost full/i)).toBeNull();
  });

  it("makes the 90 % warning prominent", () => {
    const { container } = render(
      <QuotaBar
        view={usageView({ usedBytes: 220_000_000, reservedBytes: 5_000_000 })}
        refreshing={false}
        onRefresh={() => {}}
        onSignIn={() => {}}
      />,
    );
    expect(container.querySelector("[data-state]")).toHaveAttribute("data-state", "warning90");
    expect(container.querySelector("[data-level]")).toHaveAttribute("data-level", "prominent");
    expect(screen.getByRole("status")).toHaveTextContent(
      "Your cloud space is almost full. Free up room to keep uploading.",
    );
  });

  it("makes an over-100% quota prominent instead of the 75% notice", () => {
    const { container } = render(
      <QuotaBar
        view={usageView({ usedBytes: 300_000_000, reservedBytes: 0, availableBytes: 0 })}
        refreshing={false}
        onRefresh={() => {}}
        onSignIn={() => {}}
      />,
    );
    expect(container.querySelector("[data-state]")).toHaveAttribute("data-state", "warning90");
    expect(container.querySelector("[data-level]")).toHaveAttribute("data-level", "prominent");
    expect(screen.getByRole("status")).toHaveTextContent(/almost full/i);
    expect(screen.queryByText(/You've used/)).toBeNull();
  });

  it("never shows zeros or a bar for a failed query, and retries", () => {
    const { onRefresh } = renderBar({ kind: "error" });
    expect(screen.getByText("Couldn't load cloud space")).toBeInTheDocument();
    expect(screen.queryByRole("img")).toBeNull();
    expect(screen.queryByText(/0 B|0 MB|0 GB/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(onRefresh).toHaveBeenCalledOnce();
  });

  it("says loading without numbers", () => {
    renderBar({ kind: "loading" });
    expect(screen.getByText("Checking cloud space…")).toBeInTheDocument();
    expect(screen.queryByRole("img")).toBeNull();
    expect(screen.queryByText(/MB|GB/)).toBeNull();
  });

  it("marks stale figures and offers a refresh", () => {
    const { onRefresh } = renderBar({
      kind: "usage",
      usage: USAGE,
      staleSince: 123,
      suspended: false,
    });
    expect(screen.getByRole("status")).toHaveTextContent("Not up to date");
    fireEvent.click(screen.getByRole("button", { name: "Refresh cloud space" }));
    expect(onRefresh).toHaveBeenCalledOnce();
  });

  it("says uploads are paused and keeps the bar visible", () => {
    renderBar(usageView({ uploadsEnabled: false }));
    expect(screen.getByRole("status")).toHaveTextContent("Uploads are paused right now");
    expect(screen.queryByRole("img")).toBeInTheDocument();
  });

  it("asks to sign in again when the session expired", () => {
    const { onSignIn } = renderBar({ kind: "session-expired" });
    fireEvent.click(screen.getByRole("button", { name: "Sign in again" }));
    expect(onSignIn).toHaveBeenCalledOnce();
  });

  it("says cloud storage is not available without a retry", () => {
    renderBar({ kind: "not-available" });
    expect(screen.getByText("Cloud storage isn't available yet")).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
  });
});
