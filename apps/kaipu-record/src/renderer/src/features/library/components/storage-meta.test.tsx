import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { LibraryVideo } from "@renderer/features/library/types";
import { StorageMeta } from "./storage-meta";

vi.mock("@renderer/features/analytics/use-flag", () => ({ useFlag: () => true }));

const VIDEO: LibraryVideo = {
  id: "clip",
  assetId: "asset-1",
  kind: "recording",
  title: "Clip",
  createdAt: 1,
  durationSeconds: 10,
  fileSizeBytes: 10,
  cloudSizeBytes: null,
  thumbnailUrl: null,
  availability: "cloud",
  comparison: "same",
  editing: "needs-source",
  transfer: { state: "idle" },
  derivedFromAssetId: null,
  sourceVideoAssetId: null,
  sourceTimeSeconds: null,
  editSavedAt: null,
  editExportedSavedAt: null,
  transcribedAt: null,
};

describe("StorageMeta transfer line", () => {
  it("reads a queued download as waiting to download, not upload", () => {
    render(
      <StorageMeta video={{ ...VIDEO, transfer: { state: "queued", direction: "download" } }} />,
    );
    expect(screen.getByText("Waiting to download")).toBeInTheDocument();
    expect(screen.queryByText("Waiting to upload")).toBeNull();
    expect(screen.getByText("Cloud")).toBeInTheDocument();
  });

  it("reads a failed download as a download failure", () => {
    render(
      <StorageMeta video={{ ...VIDEO, transfer: { state: "failed", direction: "download" } }} />,
    );
    expect(screen.getByText("Download failed")).toBeInTheDocument();
    expect(screen.queryByText("Upload failed")).toBeNull();
  });

  it("reads a queued upload as waiting to upload", () => {
    render(
      <StorageMeta video={{ ...VIDEO, transfer: { state: "queued", direction: "upload" } }} />,
    );
    expect(screen.getByText("Waiting to upload")).toBeInTheDocument();
  });
});
