import type { ComponentProps } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TrashConfirmDialog } from "./trash-confirm-dialog";

const workspace = vi.hoisted(() => ({ sync: null as string | null }));
vi.mock("@renderer/features/workspaces/workspaces-context", () => ({
  useOptionalWorkspaces: () => ({ active: { id: "w", name: "Work", sync: workspace.sync } }),
}));

function renderDialog(props: Partial<ComponentProps<typeof TrashConfirmDialog>> = {}) {
  const onMoveToTrash = vi.fn();
  const onDeleteNow = vi.fn();
  const onCancel = vi.fn();
  render(
    <TrashConfirmDialog
      title="My Clip"
      onCancel={onCancel}
      onMoveToTrash={onMoveToTrash}
      onDeleteNow={onDeleteNow}
      {...props}
    />,
  );
  return { onMoveToTrash, onDeleteNow, onCancel };
}

describe("TrashConfirmDialog", () => {
  beforeEach(() => {
    workspace.sync = null;
  });

  it("offers Move to Trash and says the item stays 30 days", async () => {
    const handlers = renderDialog();
    expect(screen.getByRole("heading", { name: "Move to Trash?" })).toBeInTheDocument();
    expect(screen.getByText(/My Clip/)).toBeInTheDocument();
    expect(screen.getByText(/stays in Kaipu's Trash for 30 days/i)).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Move to Trash" }));
    expect(handlers.onMoveToTrash).toHaveBeenCalledOnce();
    expect(handlers.onDeleteNow).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(handlers.onCancel).toHaveBeenCalledOnce();
  });

  it("asks a second time before a permanent delete", async () => {
    const handlers = renderDialog();
    fireEvent.click(screen.getByRole("button", { name: "Delete now" }));
    expect(screen.getByRole("heading", { name: "Delete permanently?" })).toBeInTheDocument();
    expect(screen.getByText(/This can't be undone\./)).toBeInTheDocument();
    expect(handlers.onDeleteNow).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Delete now" }));
    await waitFor(() => expect(handlers.onDeleteNow).toHaveBeenCalledOnce());
    expect(handlers.onMoveToTrash).not.toHaveBeenCalled();
  });

  it("cancels on Escape", () => {
    const handlers = renderDialog();
    fireEvent.keyDown(screen.getByRole("alertdialog"), { key: "Escape" });
    expect(handlers.onCancel).toHaveBeenCalledOnce();
  });

  it("shows a busy label and disables the actions while moving", async () => {
    let resolve!: () => void;
    const onMoveToTrash = vi.fn(
      () =>
        new Promise<void>((done) => {
          resolve = done;
        }),
    );
    renderDialog({ onMoveToTrash });
    fireEvent.click(screen.getByRole("button", { name: "Move to Trash" }));
    expect(screen.getByRole("button", { name: "Moving…" })).toBeDisabled();
    resolve();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Move to Trash" })).not.toBeDisabled(),
    );
  });

  it("says the item leaves every Mac and keeps using cloud storage, naming no provider", () => {
    workspace.sync = "google-drive";
    renderDialog();
    const warning = screen.getByText(/leaves the Library on every Mac/i);
    expect(warning).toBeInTheDocument();
    expect(warning.textContent).toMatch(/cloud storage until it is purged or deleted now/i);
    expect(warning.textContent).not.toMatch(/google|drive|dropbox|icloud/i);
  });

  it("in the Delete now stage warns the file is deleted from the cloud on every device", () => {
    workspace.sync = "google-drive";
    renderDialog();
    fireEvent.click(screen.getByRole("button", { name: "Delete now" }));
    expect(screen.getByText(/deleted from the cloud on every device/i)).toBeInTheDocument();
    expect(screen.queryByText(/keeps using/i)).toBeNull();
  });

  it("says nothing extra in a plain workspace", () => {
    renderDialog();
    expect(screen.queryByText(/leaves the Library on every Mac/i)).toBeNull();
  });

  it("says the cloud copy is deleted too, with a date, for a local-and-cloud item", () => {
    renderDialog({ hasCloudCopy: true });
    expect(screen.getByText(/The cloud copy is deleted too on .+/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Delete now" }));
    expect(screen.getByText(/The cloud copy is deleted too on .+/)).toBeInTheDocument();
  });

  it("omits the cloud copy line when there is no cloud copy", () => {
    renderDialog();
    expect(screen.queryByText(/The cloud copy is deleted too/)).toBeNull();
  });
});
