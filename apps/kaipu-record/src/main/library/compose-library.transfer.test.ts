import { describe, expect, it } from "vitest";
import type { CloudCatalogEntry, LibraryItem } from "@shared/types/library-item";
import type { LocalRecording } from "@shared/types/library-storage";
import { composeLibrary } from "./compose-library";

const local = (id: string, assetId: string): LocalRecording => ({
  id,
  assetId,
  kind: "recording",
  title: id,
  filePath: `/vault/${id}.mp4`,
  createdAt: 10,
  sizeBytes: 10,
  durationSeconds: 1,
  derivedFromAssetId: null,
  sourceVideoAssetId: null,
  sourceTimeSeconds: null,
  contentSha256: "sha",
});

const cloud = (assetId: string): CloudCatalogEntry => ({
  assetId,
  kind: "recording",
  title: "Cloud",
  revisionId: "r1",
  contentType: "video/mp4",
  sizeBytes: 10,
  contentSha256: "sha",
  durationSeconds: 1,
  hasThumbnail: false,
  derivedFromAssetId: null,
  autoUploadExcluded: false,
  createdAt: 20,
  lastVerifiedAt: 1,
  lastSeenLocalId: null,
});

const input = {
  editing: {},
  editSession: {},
  transcribed: {},
};

describe("composeLibrary transfer axis", () => {
  it("fills LibraryItem.transfer from the queue callback for local and cloud items", () => {
    const transfer = {
      state: "uploading" as const,
      progress: { sentBytes: 4, totalBytes: 10 },
    };
    const transferFor = (assetId: string): LibraryItem["transfer"] | null =>
      assetId === "local-1" || assetId === "cloud-1" ? transfer : null;
    const { items } = composeLibrary({
      ...input,
      local: [local("Demo", "local-1")],
      catalog: [cloud("cloud-1")],
      editing: { Demo: "project-available" },
      transferFor,
    });
    expect(items.find((i) => i.assetId === "local-1")?.transfer).toEqual(transfer);
    expect(items.find((i) => i.assetId === "cloud-1")?.transfer).toEqual(transfer);
  });

  it("falls back to idle without a callback or when the queue has no transfer", () => {
    const { items } = composeLibrary({
      ...input,
      local: [local("Demo", "local-1")],
      catalog: [],
      editing: {},
      transferFor: () => null,
    });
    expect(items[0]?.transfer).toEqual({ state: "idle" });
    const { items: withoutCallback } = composeLibrary({
      ...input,
      local: [local("Demo", "local-1")],
      catalog: [],
      editing: {},
    });
    expect(withoutCallback[0]?.transfer).toEqual({ state: "idle" });
  });
});
