import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EvictedDownloadEvent } from "@shared/types/library-storage";
import { EvictedDownload } from "./evicted-download";

const gate = vi.hoisted(() => ({ on: true }));
vi.mock("@renderer/features/workspaces/synced-library", () => ({
  useSyncedLibrary: () => gate.on,
}));

const real = window.electronAPI;
let push: (event: EvictedDownloadEvent) => void = () => {};
const start = vi.fn(async () => {});
const cancel = vi.fn(async () => {});

beforeEach(() => {
  gate.on = true;
  window.electronAPI = {
    ...real,
    startEvictedDownload: start,
    cancelEvictedDownload: cancel,
    onEvictedDownload: (cb: (event: EvictedDownloadEvent) => void) => {
      push = cb;
      return () => {};
    },
  } as typeof real;
});
afterEach(() => {
  window.electronAPI = real;
  vi.clearAllMocks();
});

describe("EvictedDownload", () => {
  it("offers Download, shows the percentage with Cancel, and goes away when done", () => {
    render(<EvictedDownload id="a" />);
    fireEvent.click(screen.getByRole("button", { name: "Download" }));
    expect(start).toHaveBeenCalledWith("a");
    act(() => push({ id: "a", status: { state: "downloading", percent: 42 } }));
    expect(screen.getByText("Downloading 42%")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(cancel).toHaveBeenCalledWith("a");
    act(() => push({ id: "a", status: { state: "done" } }));
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("ignores another item's progress", () => {
    render(<EvictedDownload id="a" />);
    act(() => push({ id: "b", status: { state: "downloading", percent: 10 } }));
    expect(screen.queryByText(/Downloading/)).toBeNull();
  });

  it("says stalled with Retry, naming no provider, and Retry reads again", () => {
    render(<EvictedDownload id="a" />);
    act(() => push({ id: "a", status: { state: "stalled" } }));
    expect(screen.getByText(/Download stalled/)).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/Google Drive|OneDrive|iCloud/);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(start).toHaveBeenCalledWith("a");
  });

  it("says failed with Retry", () => {
    render(<EvictedDownload id="a" />);
    act(() => push({ id: "a", status: { state: "failed" } }));
    expect(screen.getByText("Download failed")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
  });

  it("renders nothing outside a shared library (AC7)", () => {
    gate.on = false;
    const { container } = render(<EvictedDownload id="a" />);
    expect(container).toBeEmptyDOMElement();
  });
});
