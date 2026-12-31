import { act, fireEvent, render, screen } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import type { LibraryVideo } from "@renderer/features/library/types";
import { LibraryPage } from "./library-page";

const state = vi.hoisted(() => ({
  videos: [] as LibraryVideo[],
  setTags: vi.fn(),
  assign: null as null | ((next: string[]) => void),
}));

vi.mock("@renderer/features/library/hooks/use-local-library", () => ({
  useLocalLibrary: () => ({
    videos: state.videos,
    isLoading: false,
    hasError: false,
    refresh: vi.fn(),
    remove: vi.fn(async () => true),
    removeNow: vi.fn(async () => true),
    setTags: state.setTags,
  }),
}));
vi.mock("@renderer/features/library/hooks/use-tags", () => ({
  useTags: () => ({ tags: [], byId: new Map() }),
  resolveTags: () => [],
}));
vi.mock("@renderer/features/library/components/tag-panel", () => ({
  TagPanel: (props: { onAssign: (next: string[]) => void }) => {
    state.assign = props.onAssign;
    return <div>tag-panel</div>;
  },
}));

const video: LibraryVideo = {
  id: "x",
  assetId: "asset-x",
  kind: "recording",
  title: "Take",
  createdAt: 1,
  durationSeconds: 5,
  fileSizeBytes: 1,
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

describe("LibraryPage tag drawer", () => {
  it("assigns tags to a ready item, and not once it became still copying or not in the library", () => {
    state.videos = [video];
    const router = createMemoryRouter([{ path: "/library", element: <LibraryPage /> }], {
      initialEntries: ["/library"],
    });
    render(<RouterProvider router={router} />);
    fireEvent.click(screen.getAllByTitle("Tags").at(-1)!);
    state.assign!(["t1"]);
    expect(state.setTags).toHaveBeenCalledWith("x", ["t1"]);
    state.setTags.mockClear();
    for (const marker of ["stillCopying", "notInLibrary"] as const) {
      // The drawer is open when a re-list marks the item.
      state.videos = [{ ...video, [marker]: true }];
      act(() => {
        router.navigate("/library", { replace: true, state: { again: marker } });
      });
      // Even if the captured onAssign from the blocked render runs before unmount, it is ignored.
      state.assign!(["t2"]);
      expect(state.setTags).not.toHaveBeenCalled();
      // The drawer also closes so nothing is left to assign through.
      expect(screen.queryByText("tag-panel")).toBeNull();
      state.videos = [video];
      act(() => {
        router.navigate("/library", { replace: true, state: { back: marker } });
      });
      fireEvent.click(screen.getAllByTitle("Tags").at(-1)!);
      expect(screen.getByText("tag-panel")).toBeInTheDocument();
    }
    expect(state.setTags).not.toHaveBeenCalled();
  });
});
