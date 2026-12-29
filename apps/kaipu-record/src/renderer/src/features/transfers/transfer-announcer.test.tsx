import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { TransferView } from "@shared/types/cloud-transfers";
import { TransferAnnouncer } from "./transfer-announcer";

function transfer(overrides: Partial<TransferView>): TransferView {
  return {
    transferId: "00000000-0000-4000-8000-000000000001",
    direction: "upload",
    assetId: "asset-1",
    localId: "clip",
    workspaceId: "w1",
    state: "uploading",
    progress: { sentBytes: 50, totalBytes: 100 },
    error: null,
    missingBytes: null,
    attempts: 0,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

function region(): HTMLElement {
  const found = document.querySelector<HTMLElement>("[aria-live='polite']");
  if (!found) throw new Error("announcer region not rendered");
  return found;
}

describe("TransferAnnouncer", () => {
  it("does not announce transfers that already exist when the first list loads", () => {
    const { rerender } = render(<TransferAnnouncer transfers={[]} ready={false} />);
    rerender(
      <TransferAnnouncer
        ready
        transfers={[
          transfer({ state: "failed", error: "network" }),
          transfer({
            transferId: "00000000-0000-4000-8000-000000000002",
            state: "queued",
            direction: "download",
          }),
        ]}
      />,
    );
    expect(region()).toHaveTextContent("");
  });

  it("announces changes after ready and ignores progress ticks", () => {
    const { rerender } = render(<TransferAnnouncer transfers={[]} ready />);
    rerender(<TransferAnnouncer transfers={[transfer({})]} ready />);
    expect(region()).toHaveTextContent("Uploading…");
    const firstSpan = region().querySelector("span");

    rerender(
      <TransferAnnouncer
        transfers={[transfer({ progress: { sentBytes: 60, totalBytes: 100 } })]}
        ready
      />,
    );
    expect(region().querySelector("span")).toBe(firstSpan);

    rerender(
      <TransferAnnouncer
        transfers={[
          transfer({ state: "failed", error: "quota-exceeded", missingBytes: 50_000_000 }),
        ]}
        ready
      />,
    );
    expect(region()).toHaveTextContent("Free up 50 MB to continue");
  });

  it("re-announces the same copy after a transfer disappears and starts again", () => {
    const queued = transfer({
      state: "queued",
      direction: "download",
      progress: null,
    });
    const { rerender } = render(<TransferAnnouncer transfers={[]} ready />);
    rerender(<TransferAnnouncer transfers={[queued]} ready />);
    expect(region()).toHaveTextContent("Waiting to download");
    const firstSpan = region().querySelector("span");

    rerender(<TransferAnnouncer transfers={[]} ready />);
    rerender(<TransferAnnouncer transfers={[queued]} ready />);
    expect(region()).toHaveTextContent("Waiting to download");
    expect(region().querySelector("span")).not.toBe(firstSpan);
  });

  it("treats a closed-then-ready reload as a new baseline, not a state change", () => {
    const { rerender } = render(
      <TransferAnnouncer transfers={[transfer({ state: "queued", progress: null })]} ready />,
    );
    expect(region()).toHaveTextContent("");

    rerender(<TransferAnnouncer transfers={[]} ready={false} />);
    rerender(
      <TransferAnnouncer
        transfers={[transfer({ state: "failed", error: "network", progress: null })]}
        ready
      />,
    );
    expect(region()).toHaveTextContent("");

    rerender(
      <TransferAnnouncer transfers={[transfer({ state: "queued", progress: null })]} ready />,
    );
    expect(screen.getByText("Waiting to upload")).toBeInTheDocument();
  });
});
