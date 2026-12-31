import { fireEvent, render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { LibraryVideo } from "@renderer/features/library/types";
import type { SweepItem } from "@shared/sweep-session";
import { SweepMedia } from "./sweep-media";

function item(overrides: Partial<SweepItem> = {}): SweepItem {
  return {
    assetId: "asset-a",
    localId: "a",
    kind: "recording",
    title: "Clip A",
    createdAt: 0,
    sizeBytes: 1000,
    availability: "local",
    favorite: false,
    sweepKeptUntil: null,
    readOnly: false,
    editorOpenedAt: null,
    derivedFromAssetId: null,
    evicted: false,
    transfer: { state: "idle" },
    inCloud: false,
    ...overrides,
  };
}

function video(overrides: Partial<LibraryVideo> = {}): LibraryVideo {
  return {
    id: "a",
    assetId: "asset-a",
    kind: "recording",
    title: "Clip A",
    createdAt: 0,
    durationSeconds: 10,
    fileSizeBytes: 1000,
    cloudSizeBytes: null,
    thumbnailUrl: "thumb-a.jpg",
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
    ...overrides,
  };
}

describe("SweepMedia", () => {
  it("uses the thumbnail for a non-live recording card, never the video URL", () => {
    const { container } = render(<SweepMedia item={item()} video={video()} />);
    const image = container.querySelector("img");
    expect(image?.getAttribute("src")).toBe("thumb-a.jpg");
    expect(container.querySelector("video")).toBeNull();
  });

  it("plays the video only when live", () => {
    const { container } = render(<SweepMedia item={item()} video={video()} live />);
    const media = container.querySelector("video");
    expect(media?.getAttribute("src")).toContain("kaipu-media://recording/a");
    expect(container.querySelector("img")).toBeNull();
  });

  it("requests no media for an evicted item", () => {
    const { container } = render(
      <SweepMedia item={item({ evicted: true })} video={video({ evicted: "media" })} />,
    );
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("video")).toBeNull();
  });

  it("clears a previous load failure when the item changes", () => {
    const { container, rerender } = render(<SweepMedia item={item()} video={video()} />);
    fireEvent.error(container.querySelector("img")!);
    expect(container.querySelector("img")).toBeNull();
    rerender(
      <SweepMedia
        item={item({ assetId: "asset-b", localId: "b", title: "Clip B" })}
        video={video({ id: "b", assetId: "asset-b", thumbnailUrl: "thumb-b.jpg" })}
      />,
    );
    expect(container.querySelector("img")?.getAttribute("src")).toBe("thumb-b.jpg");
  });
});
