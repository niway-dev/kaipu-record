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

describe("TransferAnnouncer", () => {
  it("announces state changes but not progress ticks", () => {
    const first = transfer({});
    const { rerender } = render(<TransferAnnouncer transfers={[first]} />);
    const region = document.querySelector("[aria-live='polite']");
    expect(region).not.toBeNull();

    rerender(
      <TransferAnnouncer
        transfers={[transfer({ progress: { sentBytes: 60, totalBytes: 100 } })]}
      />,
    );
    expect(screen.queryByText("Uploading…")).toBeNull();

    rerender(
      <TransferAnnouncer
        transfers={[
          transfer({ state: "failed", error: "quota-exceeded", missingBytes: 50_000_000 }),
        ]}
      />,
    );
    expect(screen.getByText("Free up 50 MB to continue")).toBeInTheDocument();

    rerender(
      <TransferAnnouncer
        transfers={[transfer({ state: "queued", direction: "download", progress: null })]}
      />,
    );
    expect(screen.getByText("Waiting to download")).toBeInTheDocument();
  });
});
