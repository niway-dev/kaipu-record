import { beforeEach, describe, expect, it } from "vitest";
import { act, renderHook } from "@testing-library/react";
import type { LibraryVideo } from "@renderer/features/library/types";
import { forgetLibraryViews } from "@renderer/features/library/library-view-memory";
import { useLibraryFilters } from "./use-library-filters";

const videos: LibraryVideo[] = [
  {
    id: "a",
    assetId: "asset-a",
    kind: "recording",
    title: "Alpha",
    createdAt: 200,
    durationSeconds: 5,
    fileSizeBytes: 100,
    cloudSizeBytes: null,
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
  },
  {
    id: null,
    assetId: "asset-b",
    kind: "screenshot",
    title: "Bravo",
    createdAt: 100,
    durationSeconds: 5,
    fileSizeBytes: 900,
    cloudSizeBytes: 900,
    availability: "cloud",
    comparison: "same",
    editing: "project-available",
    transfer: { state: "idle" },
    derivedFromAssetId: null,
    sourceVideoAssetId: null,
    sourceTimeSeconds: null,
    editSavedAt: null,
    editExportedSavedAt: null,
    transcribedAt: null,
  },
];

describe("useLibraryFilters", () => {
  beforeEach(() => forgetLibraryViews());

  it("starts unfiltered with newest-first ordering and storage + kind counts", () => {
    const { result } = renderHook(() => useLibraryFilters(videos));
    expect(result.current.hasActiveFilters).toBe(false);
    expect(result.current.visibleItems.map((v) => v.id)).toEqual(["a", null]);
    expect(result.current.counts).toEqual({ local: 1, cloud: 1 });
    expect(result.current.kindCounts).toEqual({ all: 2, recording: 1, screenshot: 1 });
  });

  it("filters by kind and flags active filters", () => {
    const { result } = renderHook(() => useLibraryFilters(videos));
    act(() => result.current.setKindFilter("screenshot"));
    expect(result.current.hasActiveFilters).toBe(true);
    expect(result.current.visibleItems.map((v) => v.id)).toEqual([null]);
  });

  it("flags active filters and reflects them in the visible items", () => {
    const { result } = renderHook(() => useLibraryFilters(videos));
    act(() => result.current.setStorageFilter("cloud"));
    expect(result.current.hasActiveFilters).toBe(true);
    expect(result.current.visibleItems.map((v) => v.id)).toEqual([null]);
  });

  it("filters favourites with one toggle chip and counts them", () => {
    const starred = { ...videos[0]!, id: "s", assetId: "asset-s", favorite: true };
    const { result } = renderHook(() => useLibraryFilters([starred, videos[1]!]));
    expect(result.current.favoriteCount).toBe(1);
    act(() => result.current.setFavoritesOnly(true));
    expect(result.current.hasActiveFilters).toBe(true);
    expect(result.current.visibleItems.map((v) => v.id)).toEqual(["s"]);
    act(() => result.current.clearFilters());
    expect(result.current.favoritesOnly).toBe(false);
    expect(result.current.visibleItems).toHaveLength(2);
  });

  it("clears the storage filter and search but keeps the sort order", () => {
    const { result } = renderHook(() => useLibraryFilters(videos));
    act(() => {
      result.current.setStorageFilter("cloud");
      result.current.setSearchTerm("brav");
      result.current.setSortKey("largest");
    });
    act(() => result.current.clearFilters());
    expect(result.current.hasActiveFilters).toBe(false);
    expect(result.current.sortKey).toBe("largest");
    expect(result.current.visibleItems.map((v) => v.id)).toEqual([null, "a"]);
  });

  it("comes back with the filters, search, sort and layout it had when the page left", () => {
    const first = renderHook(() => useLibraryFilters(videos, [], "ws-1"));
    act(() => {
      first.result.current.setKindFilter("recording");
      first.result.current.setSearchTerm("alp");
      first.result.current.setSortKey("largest");
      first.result.current.setLayout("list");
    });
    first.unmount();

    const back = renderHook(() => useLibraryFilters(videos, [], "ws-1"));
    expect(back.result.current.kindFilter).toBe("recording");
    expect(back.result.current.searchTerm).toBe("alp");
    expect(back.result.current.sortKey).toBe("largest");
    expect(back.result.current.layout).toBe("list");
    expect(back.result.current.visibleItems.map((v) => v.id)).toEqual(["a"]);
  });

  it("keeps each workspace's state apart, also when the workspace changes under the page", () => {
    const { result, rerender } = renderHook(({ scope }) => useLibraryFilters(videos, [], scope), {
      initialProps: { scope: "ws-1" },
    });
    act(() => result.current.setSearchTerm("alp"));

    rerender({ scope: "ws-2" });
    expect(result.current.searchTerm).toBe("");
    act(() => result.current.setKindFilter("screenshot"));

    rerender({ scope: "ws-1" });
    expect(result.current.searchTerm).toBe("alp");
    expect(result.current.kindFilter).toBe("all");
  });
});
