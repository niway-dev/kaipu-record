import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LibraryVideo } from "@renderer/features/library/types";
import { dismissToast, getToasts } from "@renderer/ui/toast-store";
import { VAULT_MAINTENANCE_MARKER } from "@shared/types/library-storage";
import { CapturesPanel, type CapturesPanelProps } from "./captures-panel";

// `useFlag` reads PostHog; the tests pin each side of timeline-levels (NIW2-772).
const flags = vi.hoisted(() => ({ "timeline-levels": false }) as Record<string, boolean>);
vi.mock("@renderer/features/analytics", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@renderer/features/analytics")>()),
  useFlag: (name: string) => flags[name] ?? false,
}));

function capture(over: Partial<LibraryVideo>): LibraryVideo {
  return {
    id: "frame-1",
    assetId: "asset-1",
    kind: "screenshot",
    title: "Demo frame 1m23s",
    createdAt: 1,
    durationSeconds: 0,
    fileSizeBytes: 10,
    cloudSizeBytes: null,
    thumbnailUrl: "kaipu-media://screenshot/frame-1",
    sourceVideoAssetId: "video-1",
    sourceTimeSeconds: 83.4,
    ...over,
  } as LibraryVideo;
}

function renderPanel(over: Partial<CapturesPanelProps> = {}): CapturesPanelProps {
  const props: CapturesPanelProps = {
    captures: [],
    loaded: true,
    onSeek: vi.fn(),
    onAddFromLibrary: vi.fn(),
    onTrash: vi.fn(async () => {}),
    onDeleteNow: vi.fn(async () => {}),
    onClose: vi.fn(),
    ...over,
  };
  render(<CapturesPanel {...props} />);
  return props;
}

const original = { ...window.electronAPI };
beforeEach(() => {
  flags["timeline-levels"] = false;
  window.electronAPI.copyScreenshotById = vi.fn(async () => {});
});
afterEach(() => {
  cleanup();
  Object.assign(window.electronAPI, original);
  for (const toast of getToasts()) dismissToast(toast.id);
});

describe("CapturesPanel", () => {
  it("is marked as the editorVideo.capturesPanel area", () => {
    renderPanel();
    expect(document.querySelector('[data-ui-area="editorVideo.capturesPanel"]')).not.toBeNull();
  });

  it("with nothing captured, says so and where to capture", () => {
    renderPanel();
    expect(screen.getByText(/No captures of this video yet\./)).toBeInTheDocument();
    expect(screen.getByText(/camera in the top bar/)).toBeInTheDocument();
  });

  it("waits for the first read before saying there is nothing", () => {
    renderPanel({ loaded: false });
    expect(screen.queryByText(/No captures of this video yet/)).toBeNull();
  });

  it("lists each capture in the given order with its time", () => {
    renderPanel({
      captures: [
        capture({ assetId: "b", sourceTimeSeconds: 12.3, id: "b" }),
        capture({ assetId: "a", sourceTimeSeconds: 83.4, id: "a" }),
      ],
    });
    const items = screen.getAllByTestId("capture-item");
    expect(items).toHaveLength(2);
    expect(within(items[0]).getByText("0:12.3")).toBeInTheDocument();
    expect(within(items[1]).getByText("1:23.4")).toBeInTheDocument();
    expect(items[0].querySelector("img")).toHaveAttribute(
      "src",
      "kaipu-media://screenshot/frame-1",
    );
  });

  it("has no Go to on a capture with no time (a slide frame), but keeps Copy and Delete", () => {
    renderPanel({ captures: [capture({ sourceTimeSeconds: null })] });
    expect(screen.queryByRole("button", { name: /Go to/ })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Copy image" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Delete capture" })).toBeInTheDocument();
  });

  describe("with timeline-levels off (the default)", () => {
    it("has no add button, and keeps Go to, Copy and Delete", () => {
      renderPanel({ captures: [capture({ id: "a" }), capture({ id: "b", assetId: "b" })] });
      expect(screen.queryByRole("button", { name: "Add from Library…" })).toBeNull();
      expect(screen.getAllByRole("button", { name: "Go to 1:23.4" })).toHaveLength(2);
      expect(screen.getAllByRole("button", { name: "Copy image" })).toHaveLength(2);
      expect(screen.getAllByRole("button", { name: "Delete capture" })).toHaveLength(2);
    });
  });

  describe("with timeline-levels on", () => {
    beforeEach(() => {
      flags["timeline-levels"] = true;
    });

    it("the add button opens Add from Library with that capture, and adds nothing itself", () => {
      const target = capture({ id: "frame-3" });
      const props = renderPanel({ captures: [capture({ id: "other", assetId: "o" }), target] });
      fireEvent.click(screen.getAllByRole("button", { name: "Add from Library…" })[1]);
      expect(props.onAddFromLibrary).toHaveBeenCalledOnce();
      expect(props.onAddFromLibrary).toHaveBeenCalledWith(target);
    });
  });

  it("seeks to the capture's source time from its Go to button", () => {
    const props = renderPanel({ captures: [capture({ sourceTimeSeconds: 83.4 })] });
    fireEvent.click(screen.getByRole("button", { name: "Go to 1:23.4" }));
    expect(props.onSeek).toHaveBeenCalledWith(83.4, undefined, "video-1");
  });

  it("tells the Go to handler which copy of the recording the capture came from", () => {
    const props = renderPanel({
      captures: [capture({ sourceTimeSeconds: 83.4, sourceSceneSourceId: "b2" })],
    });
    fireEvent.click(screen.getByRole("button", { name: "Go to 1:23.4" }));
    expect(props.onSeek).toHaveBeenCalledWith(83.4, "b2", "video-1");
  });

  it("asks before moving to Trash and moves only on confirm", async () => {
    const target = capture({ id: "frame-9", title: "Demo frame 9s" });
    const props = renderPanel({ captures: [target] });
    fireEvent.click(screen.getByRole("button", { name: "Delete capture" }));
    expect(props.onTrash).not.toHaveBeenCalled();
    expect(screen.getByText(/Demo frame 9s/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Move to Trash" }));
    await waitFor(() => expect(props.onTrash).toHaveBeenCalledWith(target));
  });

  it("asks a second time before Delete now deletes permanently", async () => {
    const target = capture({ id: "frame-9", title: "Demo frame 9s" });
    const props = renderPanel({ captures: [target] });
    fireEvent.click(screen.getByRole("button", { name: "Delete capture" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete now" }));
    expect(props.onDeleteNow).not.toHaveBeenCalled();
    expect(screen.getByRole("heading", { name: "Delete permanently?" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Delete now" }));
    await waitFor(() => expect(props.onDeleteNow).toHaveBeenCalledWith(target));
    expect(props.onTrash).not.toHaveBeenCalled();
  });

  it("cancel closes the dialog without deleting", () => {
    const props = renderPanel({ captures: [capture({})] });
    fireEvent.click(screen.getByRole("button", { name: "Delete capture" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(props.onTrash).not.toHaveBeenCalled();
    expect(props.onDeleteNow).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
  });

  it("reports a failed delete and keeps the item", async () => {
    const props = renderPanel({
      captures: [capture({})],
      onTrash: vi.fn(async () => {
        throw new Error("busy");
      }),
    });
    fireEvent.click(screen.getByRole("button", { name: "Delete capture" }));
    fireEvent.click(screen.getByRole("button", { name: "Move to Trash" }));
    await waitFor(() => expect(props.onTrash).toHaveBeenCalled());
    await waitFor(() => expect(getToasts().length).toBeGreaterThan(0));
    expect(screen.getAllByTestId("capture-item")).toHaveLength(1);
  });

  it("says the files are being fixed when the vault refuses the delete", async () => {
    renderPanel({
      captures: [capture({})],
      onTrash: vi.fn(async () => {
        throw new Error(`refused: ${VAULT_MAINTENANCE_MARKER}`);
      }),
    });
    fireEvent.click(screen.getByRole("button", { name: "Delete capture" }));
    fireEvent.click(screen.getByRole("button", { name: "Move to Trash" }));
    await waitFor(() =>
      expect(getToasts().map((t) => t.message)).toEqual([
        "Kaipu is fixing your files. Try again in a moment.",
      ]),
    );
    expect(screen.getAllByTestId("capture-item")).toHaveLength(1);
  });

  it("copies the image by its library id and confirms", async () => {
    renderPanel({ captures: [capture({ id: "frame-9" })] });
    fireEvent.click(screen.getByRole("button", { name: "Copy image" }));
    await waitFor(() =>
      expect(window.electronAPI.copyScreenshotById).toHaveBeenCalledWith("frame-9"),
    );
    await waitFor(() => expect(getToasts().map((t) => t.message)).toContain("Image copied"));
  });

  it("tells the user when copying fails", async () => {
    window.electronAPI.copyScreenshotById = vi.fn(async () => {
      throw new Error("clipboard");
    });
    renderPanel({ captures: [capture({})] });
    fireEvent.click(screen.getByRole("button", { name: "Copy image" }));
    await waitFor(() =>
      expect(getToasts().map((t) => t.message)).toContain(
        "Couldn't copy the screenshot to the clipboard.",
      ),
    );
  });
});
