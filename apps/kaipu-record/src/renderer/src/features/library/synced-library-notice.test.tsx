import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SyncedLibraryNotice } from "./synced-library-notice";

const gate = vi.hoisted(() => ({ on: true }));
vi.mock("@renderer/features/workspaces/synced-library", () => ({
  useSyncedLibrary: () => gate.on,
}));

describe("SyncedLibraryNotice", () => {
  beforeEach(() => {
    gate.on = true;
  });

  it("opens the help panel from the header link and closes it with Done", () => {
    render(<SyncedLibraryNotice checking={false} />);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Use one library on several Macs" }));
    const dialog = screen.getByRole("alertdialog");
    expect(dialog.textContent).toContain("Edit on one Mac at a time");
    expect(dialog.textContent).toContain("Not in the library yet");
    expect(dialog.querySelector('[data-ui-area="library.sharedLibraryHelp"]')).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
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
