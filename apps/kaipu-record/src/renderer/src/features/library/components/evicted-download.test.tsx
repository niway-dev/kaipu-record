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

  it("opened mid-download, asks main for the current state instead of showing Download", async () => {
    window.electronAPI = {
      ...window.electronAPI,
      evictedDownloadStatus: async () => ({ state: "downloading", percent: 55 }),
    } as typeof real;
    render(<EvictedDownload id="a" />);
    expect(await screen.findByText("Downloading 55%")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Download" })).toBeNull();
  });

  it("ignores an older downloading status response when an idle cancel event arrived first", async () => {
    let resolveStatus!: (s: { state: "downloading"; percent: number }) => void;
    window.electronAPI = {
      ...window.electronAPI,
      evictedDownloadStatus: () =>
        new Promise((resolve) => {
          resolveStatus = resolve;
        }),
    } as typeof real;
    render(<EvictedDownload id="a" />);
    // Download was cancelled before the initial status query resolved.
    act(() => push({ id: "a", status: { state: "idle" } }));
    await act(async () => {
      resolveStatus({ state: "downloading", percent: 55 });
      await Promise.resolve();
    });
    expect(screen.getByRole("button", { name: "Download" })).toBeInTheDocument();
    expect(screen.queryByText(/Downloading/)).toBeNull();
  });

  it("shares one subscription across every item and drops it with the last one", () => {
    const unsubscribe = vi.fn();
    const subscribe = vi.fn((cb: (event: EvictedDownloadEvent) => void) => {
      push = cb;
      return unsubscribe;
    });
    window.electronAPI = { ...window.electronAPI, onEvictedDownload: subscribe } as typeof real;
    const first = render(<EvictedDownload id="a" />);
    const second = render(<EvictedDownload id="b" />);
    render(<EvictedDownload id="c" />).unmount();
    expect(subscribe).toHaveBeenCalledTimes(1);
    act(() => push({ id: "b", status: { state: "downloading", percent: 7 } }));
    expect(second.container.textContent).toContain("Downloading 7%");
    expect(first.container.textContent).not.toContain("Downloading");
    first.unmount();
    expect(unsubscribe).not.toHaveBeenCalled();
    second.unmount();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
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
