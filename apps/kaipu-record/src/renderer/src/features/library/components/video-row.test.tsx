import { act, render, screen, fireEvent } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LibraryVideo } from "@renderer/features/library/types";
import { VideoRow } from "./video-row";
import { stubTranscriptionStatus } from "./stub-transcription-status";

function makeVideo(overrides: Partial<LibraryVideo> = {}): LibraryVideo {
  return {
    id: "v1",
    assetId: "asset-v1",
    kind: "recording",
    title: "My Recording",
    createdAt: 1_700_000_000_000,
    durationSeconds: 65,
    fileSizeBytes: 12_000_000,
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
    ...overrides,
  };
}

function renderRow(overrides: Partial<React.ComponentProps<typeof VideoRow>> = {}) {
  const onNavigate = vi.fn();
  const onDelete = vi.fn();
  const result = render(
    <VideoRow video={makeVideo()} onNavigate={onNavigate} onDelete={onDelete} {...overrides} />,
  );
  return { ...result, onNavigate, onDelete };
}

const transcribeFlag = vi.hoisted(() => ({ on: false }));
vi.mock("@renderer/features/analytics/use-flag", () => ({ useFlag: () => transcribeFlag.on }));

const realElectronApi = window.electronAPI;

describe("VideoRow", () => {
  it("shows the neutral Not downloaded poster in the list for an offloaded file, like the grid card", () => {
    renderRow({ video: makeVideo({ evicted: "media" }) });
    expect(screen.getByText("Not downloaded")).toBeInTheDocument();
    expect(
      screen.getByTitle("Not downloaded: download it in Finder to open it here."),
    ).toBeInTheDocument();
  });

  it("keeps the plain film icon for a row without a poster that is not offloaded", () => {
    renderRow({ video: makeVideo() });
    expect(screen.queryByText("Not downloaded")).not.toBeInTheDocument();
  });

  it("says an imported video was imported in its specs line (NIW2-579)", () => {
    renderRow({
      video: makeVideo({ capture: { mode: "import", width: 1920, height: 1080, ratio: null } }),
    });
    expect(screen.getByText(/· Imported$/)).toBeInTheDocument();
  });

  it("says nothing about importing for a recording made in Kaipu", () => {
    renderRow({
      video: makeVideo({ capture: { mode: "screen", width: 1920, height: 1080, ratio: null } }),
    });
    expect(screen.queryByText(/Imported/)).toBeNull();
  });

  it("tags an original as the master; a copy keeps its kind badge (NIW2-585)", () => {
    const { rerender } = renderRow();
    expect(screen.getByText("Master · full quality")).toBeInTheDocument();
    rerender(
      <VideoRow
        video={makeVideo({ derivedFromAssetId: "src" })}
        onNavigate={vi.fn()}
        onDelete={vi.fn()}
      />,
    );
    expect(screen.queryByText("Master · full quality")).toBeNull();
    expect(screen.getByText("Recording")).toBeInTheDocument();
  });

  it("tags an original screenshot as the master and keeps its Screenshot badge", () => {
    renderRow({ video: makeVideo({ kind: "screenshot", durationSeconds: 0 }) });
    const tag = screen.getByText("Master · full quality");
    expect(tag.closest("[title]")?.getAttribute("title")).toMatch(/original screenshot/);
    expect(screen.getByText("Screenshot")).toBeInTheDocument();
  });

  it("Export a copy opens Export without opening the row (NIW2-585)", () => {
    const onPrepare = vi.fn();
    const { onNavigate } = renderRow({ onPrepare });
    fireEvent.click(screen.getByRole("button", { name: "Export a copy" }));
    expect(onPrepare).toHaveBeenCalledOnce();
    expect(onNavigate).not.toHaveBeenCalled();
  });

  it("navigates when the row is clicked", () => {
    const { container, onNavigate } = renderRow();
    fireEvent.click(container.firstChild as HTMLElement);
    expect(onNavigate).toHaveBeenCalledTimes(1);
  });

  it("navigates on Enter and Space (keyboard a11y)", () => {
    const { container, onNavigate } = renderRow();
    const row = container.firstChild as HTMLElement;
    fireEvent.keyDown(row, { key: "Enter" });
    fireEvent.keyDown(row, { key: " " });
    expect(onNavigate).toHaveBeenCalledTimes(2);
  });

  it("deletes without navigating — action clicks don't bubble to the row", () => {
    const { onDelete, onNavigate } = renderRow();
    fireEvent.click(screen.getByTitle("Delete"));
    expect(onDelete).toHaveBeenCalledTimes(1);
    expect(onNavigate).not.toHaveBeenCalled();
  });

  it("hides the delete action for a cloud-only item (nothing local to delete)", () => {
    renderRow({ video: makeVideo({ id: null, availability: "cloud" }) });
    expect(screen.queryByTitle("Delete")).toBeNull();
  });

  it("shows the location label per availability", () => {
    renderRow({ video: makeVideo({ availability: "local" }) });
    expect(screen.getByText("Local")).toBeInTheDocument();
  });

  it("shows the cloud label for a cloud-only item", () => {
    renderRow({ video: makeVideo({ id: null, availability: "cloud" }) });
    expect(screen.getByText("Cloud")).toBeInTheDocument();
  });

  it("shows the combined label for an item that is both local and cloud", () => {
    renderRow({ video: makeVideo({ availability: "local-and-cloud" }) });
    expect(screen.getByText("Local and cloud")).toBeInTheDocument();
  });

  it("shows the unavailable label when the local file can't be reached", () => {
    renderRow({ video: makeVideo({ availability: "local-unavailable" }) });
    expect(screen.getByText("Local location unavailable")).toBeInTheDocument();
  });

  it("falls back to 'Untitled recording' for an empty title", () => {
    renderRow({ video: makeVideo({ title: "" }) });
    expect(screen.getByText("Untitled recording")).toBeInTheDocument();
  });

  it("hides the duration for screenshots (no bogus 0:00)", () => {
    const { container } = renderRow({
      video: makeVideo({ kind: "screenshot", durationSeconds: 0 }),
    });
    expect(container.textContent).not.toMatch(/\d:\d\d/);
  });

  it("shows the edit badge when given one", () => {
    renderRow({ badge: "never-exported" });
    expect(screen.getByText(/edited · not exported/i)).toBeInTheDocument();
  });
});

describe("VideoRow keyboard and select mode (PR 479)", () => {
  it("Enter on a control inside the row does not open the row", () => {
    const { onNavigate } = renderRow({ moveMenu: <button type="button">menu</button> });
    fireEvent.keyDown(screen.getByRole("button", { name: "menu" }), { key: "Enter" });
    expect(onNavigate).not.toHaveBeenCalled();
  });

  it("in select mode the row says whether it is checked", () => {
    const selection = { checked: true, disabledReason: null, label: "Select", onToggle: vi.fn() };
    const { container } = renderRow({ selection });
    expect(container.firstElementChild).toHaveAttribute("aria-pressed", "true");
  });
});

describe("VideoRow Transcribe button (NIW2-818)", () => {
  beforeEach(() => {
    transcribeFlag.on = false;
  });
  afterEach(() => {
    window.electronAPI = realElectronApi;
  });

  it("shows nothing and reads nothing with the flag off", async () => {
    const getStatus = stubTranscriptionStatus("ready");
    render(<VideoRow video={makeVideo()} onNavigate={vi.fn()} onDelete={vi.fn()} />);
    await act(async () => {});
    expect(screen.queryByRole("button", { name: "Transcribe" })).toBeNull();
    expect(getStatus).not.toHaveBeenCalled();
  });

  it("offers Transcribe on a local recording with the flag on, in its catalog area", async () => {
    transcribeFlag.on = true;
    stubTranscriptionStatus("ready");
    const { container } = render(
      <VideoRow video={makeVideo()} onNavigate={vi.fn()} onDelete={vi.fn()} />,
    );
    expect(await screen.findByRole("button", { name: "Transcribe" })).toBeInTheDocument();
    expect(container.querySelector('[data-ui-area="library.videoRowTranscribe"]')).not.toBeNull();
  });

  it("clicking Transcribe does not open the item", async () => {
    transcribeFlag.on = true;
    stubTranscriptionStatus("missing");
    const onNavigate = vi.fn();
    render(<VideoRow video={makeVideo()} onNavigate={onNavigate} onDelete={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "Transcribe" }));
    expect(await screen.findByRole("alertdialog")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    expect(onNavigate).not.toHaveBeenCalled();
  });

  it.each([
    ["a screenshot", { kind: "screenshot" as const }],
    ["a GIF export", { kind: "gif" as const }],
    ["a cloud-only item", { id: null }],
  ])("is not offered for %s", async (_name, over) => {
    transcribeFlag.on = true;
    stubTranscriptionStatus("ready");
    render(<VideoRow video={makeVideo(over)} onNavigate={vi.fn()} onDelete={vi.fn()} />);
    await act(async () => {});
    expect(screen.queryByRole("button", { name: "Transcribe" })).toBeNull();
  });

  it("shows a Transcribed badge for a video that already has a transcript", async () => {
    transcribeFlag.on = true;
    stubTranscriptionStatus("ready");
    render(
      <VideoRow video={makeVideo({ transcribedAt: 5 })} onNavigate={vi.fn()} onDelete={vi.fn()} />,
    );
    expect(await screen.findByTestId("transcribe-done")).toHaveTextContent("Transcribed");
  });

  it("does not open an item that is still copying, and opens an outside file read-only", () => {
    const { onNavigate, rerender } = renderRow({ video: makeVideo({ stillCopying: true }) });
    fireEvent.click(screen.getByRole("button", { name: /My Recording/ }));
    fireEvent.keyDown(screen.getByRole("button", { name: /My Recording/ }), { key: "Enter" });
    expect(onNavigate).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: /My Recording/ })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    rerender(
      <VideoRow
        video={makeVideo({ notInLibrary: true })}
        onNavigate={onNavigate}
        onDelete={vi.fn()}
      />,
    );
    // The row offers no delete action for a file with no record, but it does open.
    expect(screen.queryByTitle("Delete")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /My Recording/ }));
    expect(onNavigate).toHaveBeenCalledTimes(1);
  });
});
