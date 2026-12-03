import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SyncedLibraryNotice, SHARED_LIBRARY_HELP_URL } from "./synced-library-notice";

const gate = vi.hoisted(() => ({ on: true }));
vi.mock("@renderer/features/workspaces/synced-library", () => ({
  useSyncedLibrary: () => gate.on,
}));

describe("SyncedLibraryNotice", () => {
  beforeEach(() => {
    gate.on = true;
  });

  it("links the help page and opens it outside the app", () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    render(<SyncedLibraryNotice checking={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Use one library on several Macs" }));
    expect(open).toHaveBeenCalledWith(SHARED_LIBRARY_HELP_URL, "_blank");
    expect(screen.queryByText("Checking the folder…")).toBeNull();
  });

  it("says the folder is being checked while a poll is stalled", () => {
    render(<SyncedLibraryNotice checking />);
    expect(screen.getByRole("status").textContent).toBe("Checking the folder…");
  });

  it("renders nothing for a plain workspace or with the flag off", () => {
    gate.on = false;
    const { container } = render(<SyncedLibraryNotice checking />);
    expect(container.innerHTML).toBe("");
  });

  it("marks its areas for the UI map", () => {
    const { container } = render(<SyncedLibraryNotice checking />);
    const areas = [...container.querySelectorAll("[data-ui-area]")].map((e) =>
      e.getAttribute("data-ui-area"),
    );
    expect(areas).toEqual(["library.folderStatus", "library.helpLink"]);
  });
});
