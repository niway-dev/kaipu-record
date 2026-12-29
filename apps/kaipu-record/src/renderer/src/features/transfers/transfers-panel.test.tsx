import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import type { TransferView } from "@shared/types/cloud-transfers";
import type { LibraryVideo } from "@renderer/features/library/types";
import { TransfersPanel, type TransfersPanelProps } from "./transfers-panel";

const VIDEO: LibraryVideo = {
  id: "clip",
  assetId: "asset-1",
  kind: "recording",
  title: "My clip",
  createdAt: 1,
  durationSeconds: 10,
  fileSizeBytes: 100,
  cloudSizeBytes: null,
  thumbnailUrl: null,
  availability: "local",
  comparison: "same",
  editing: "project-available",
  transfer: { state: "idle" },
  derivedFromAssetId: null,
  sourceVideoAssetId: null,
  sourceTimeSeconds: null,
  editSavedAt: null,
  editExportedSavedAt: null,
  transcribedAt: null,
};

function makeTransfer(overrides: Partial<TransferView>): TransferView {
  return {
    transferId: "00000000-0000-4000-8000-000000000001",
    direction: "upload",
    assetId: "asset-1",
    localId: "clip",
    workspaceId: "w1",
    state: "queued",
    progress: null,
    error: null,
    missingBytes: null,
    attempts: 0,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

function renderPanel(overrides: Partial<TransfersPanelProps> = {}) {
  const props: TransfersPanelProps = {
    transfers: [],
    videos: [VIDEO],
    onClose: vi.fn(),
    onCancel: vi.fn(),
    onRetry: vi.fn(),
    onRetryAll: vi.fn(),
    onClearFinished: vi.fn(),
    onSignIn: vi.fn(),
    ...overrides,
  };
  render(<TransfersPanel {...props} />);
  return props;
}

describe("TransfersPanel", () => {
  it("shows an empty state without footer actions", () => {
    renderPanel();
    expect(screen.getByRole("dialog", { name: "Transfers" })).toBeInTheDocument();
    expect(screen.getByText("No transfers right now.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Retry pending transfers" })).toBeNull();
  });

  const states = [
    "queued",
    "preparing",
    "uploading",
    "verifying",
    "downloading",
    "paused-offline",
    "paused-auth",
    "interrupted",
    "cancelling",
    "failed",
    "deleting",
  ] as const;

  for (const state of states) {
    it(`shows the ${state} state with the controls the table allows`, () => {
      const direction = state === "downloading" ? "download" : "upload";
      const { container } = render(
        <TransfersPanel
          transfers={[makeTransfer({ state, direction })]}
          videos={[VIDEO]}
          onClose={() => {}}
          onCancel={() => {}}
          onRetry={() => {}}
          onRetryAll={() => {}}
          onClearFinished={() => {}}
          onSignIn={() => {}}
        />,
      );
      const item = container.querySelector(`[data-state="${state}"]`) as HTMLElement;
      expect(item).not.toBeNull();
      expect(within(item).getByText("My clip")).toBeInTheDocument();
      const cancel = within(item).queryByRole("button", { name: "Cancel" });
      const retry = within(item).queryByRole("button", { name: "Retry" });
      const signIn = within(item).queryByRole("button", { name: "Sign in" });
      const cancellable = [
        "queued",
        "preparing",
        "uploading",
        "downloading",
        "paused-offline",
        "interrupted",
        "failed",
      ].includes(state);
      expect(Boolean(cancel)).toBe(cancellable);
      expect(Boolean(retry)).toBe(state === "interrupted" || state === "failed");
      expect(Boolean(signIn)).toBe(state === "paused-auth");
    });
  }

  it("shows real percentage only when bytes are known and indeterminate for preparing/verifying", () => {
    const { rerender } = render(
      <TransfersPanel
        transfers={[
          makeTransfer({
            state: "uploading",
            progress: { sentBytes: 50_000_000, totalBytes: 100_000_000 },
          }),
        ]}
        videos={[VIDEO]}
        onClose={() => {}}
        onCancel={() => {}}
        onRetry={() => {}}
        onRetryAll={() => {}}
        onClearFinished={() => {}}
        onSignIn={() => {}}
      />,
    );
    const bar = screen.getByRole("progressbar");
    expect(bar).toHaveAttribute("aria-valuenow", "50");
    expect(screen.getByText("Uploading… 50%")).toBeInTheDocument();
    expect(screen.getByText("50 MB of 100 MB")).toBeInTheDocument();

    rerender(
      <TransfersPanel
        transfers={[makeTransfer({ state: "preparing" })]}
        videos={[VIDEO]}
        onClose={() => {}}
        onCancel={() => {}}
        onRetry={() => {}}
        onRetryAll={() => {}}
        onClearFinished={() => {}}
        onSignIn={() => {}}
      />,
    );
    expect(screen.getByRole("progressbar")).not.toHaveAttribute("aria-valuenow");
    expect(screen.queryByText(/%$/)).toBeNull();
  });

  it("shows the server missing bytes for a quota failure", () => {
    renderPanel({
      transfers: [
        makeTransfer({
          state: "failed",
          error: "quota-exceeded",
          missingBytes: 50_000_000,
        }),
      ],
    });
    expect(screen.getByRole("status")).toHaveTextContent("Free up 50 MB to continue");
  });

  it("wires Cancel, Retry, Sign in, Retry pending transfers and Clear finished", () => {
    const props = renderPanel({
      transfers: [
        makeTransfer({ transferId: "failed-1", state: "failed", error: "network" }),
        makeTransfer({ transferId: "paused-1", state: "paused-auth" }),
      ],
    });
    const items = document.querySelectorAll("[data-state]");
    fireEvent.click(within(items[0] as HTMLElement).getByRole("button", { name: "Cancel" }));
    fireEvent.click(within(items[0] as HTMLElement).getByRole("button", { name: "Retry" }));
    fireEvent.click(within(items[1] as HTMLElement).getByRole("button", { name: "Sign in" }));
    fireEvent.click(screen.getByRole("button", { name: "Retry pending transfers" }));
    fireEvent.click(screen.getByRole("button", { name: "Clear finished" }));
    expect(props.onCancel).toHaveBeenCalledWith("failed-1");
    expect(props.onRetry).toHaveBeenCalledWith("failed-1");
    expect(props.onSignIn).toHaveBeenCalledOnce();
    expect(props.onRetryAll).toHaveBeenCalledOnce();
    expect(props.onClearFinished).toHaveBeenCalledOnce();
  });

  it("disables the footer actions when nothing is pending or finished", () => {
    renderPanel({ transfers: [makeTransfer({ state: "uploading" })] });
    expect(screen.getByRole("button", { name: "Retry pending transfers" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Clear finished" })).toBeDisabled();
  });

  it("closes on Escape", () => {
    const props = renderPanel();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(props.onClose).toHaveBeenCalledOnce();
  });

  it("moves focus into the panel and restores the opener on close", () => {
    const onClose = vi.fn();
    function Harness({ open }: { open: boolean }): React.JSX.Element {
      return (
        <>
          <button type="button">Open transfers</button>
          {open && (
            <TransfersPanel
              transfers={[]}
              videos={[VIDEO]}
              onClose={onClose}
              onCancel={() => {}}
              onRetry={() => {}}
              onRetryAll={() => {}}
              onClearFinished={() => {}}
              onSignIn={() => {}}
            />
          )}
        </>
      );
    }
    const { rerender } = render(<Harness open={false} />);
    const opener = screen.getByRole("button", { name: "Open transfers" });
    opener.focus();
    rerender(<Harness open />);
    expect(screen.getByRole("button", { name: "Close transfers" })).toHaveFocus();
    rerender(<Harness open={false} />);
    expect(opener).toHaveFocus();
  });
});
