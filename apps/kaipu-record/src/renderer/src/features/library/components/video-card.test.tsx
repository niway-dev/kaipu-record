import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { VideoCard } from "./video-card";
import type { LibraryVideo } from "../types";
import { stubTranscriptionStatus } from "./stub-transcription-status";

const video: LibraryVideo = {
  id: "x",
  assetId: "asset-x",
  kind: "recording",
  title: "My Recording",
  createdAt: Date.now() - 3_600_000,
  durationSeconds: 95,
  fileSizeBytes: 32_000_000,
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

const realElectronApi = window.electronAPI;

describe("VideoCard", () => {
  it("labels a file with no record and a file still arriving, and hides Delete for a still-copying one", () => {
    const { rerender } = render(
      <VideoCard
        video={{ ...video, notInLibrary: true }}
        onNavigate={vi.fn()}
        onDelete={vi.fn()}
      />,
    );
    expect(screen.getByText("Not in the library yet")).toBeInTheDocument();
    rerender(
      <VideoCard
        video={{ ...video, stillCopying: true }}
        onNavigate={vi.fn()}
        onDelete={vi.fn()}
      />,
    );
    expect(screen.getByText("Still copying")).toBeInTheDocument();
    expect(screen.getAllByRole("button")[0]).toHaveAttribute("aria-disabled", "true");
    // Read-only: no delete action while the provider is still delivering the file.
    expect(screen.queryByTitle("Delete")).toBeNull();
    rerender(<VideoCard video={video} onNavigate={vi.fn()} onDelete={vi.fn()} />);
    expect(screen.getByTitle("Delete")).toBeInTheDocument();
  });

  it("shows the neutral Not downloaded poster for an evicted file, naming no provider", () => {
    render(
      <VideoCard video={{ ...video, evicted: "media" }} onNavigate={vi.fn()} onDelete={vi.fn()} />,
    );
    expect(screen.getByText("Not downloaded")).toBeInTheDocument();
    expect(
      screen.getByTitle("Not downloaded: download it in Finder to open it here."),
    ).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/Google Drive|OneDrive|iCloud|provider/);
  });

  it("shows the star badge only on a favourite card", () => {
    const { container, rerender } = render(
      <VideoCard video={{ ...video, favorite: true }} onNavigate={vi.fn()} onDelete={vi.fn()} />,
    );
    expect(container.querySelector('[data-favorite="true"]')).not.toBeNull();
    rerender(<VideoCard video={video} onNavigate={vi.fn()} onDelete={vi.fn()} />);
    expect(container.querySelector('[data-favorite="true"]')).toBeNull();
  });

  it("tags the poster with how the recording was captured, and nothing without it", () => {
    const { rerender } = render(
      <VideoCard
        video={{
          ...video,
          capture: { mode: "area", width: 1280, height: 720, ratio: "16:9" },
        }}
        onNavigate={vi.fn()}
        onDelete={vi.fn()}
      />,
    );
    expect(screen.getByText("FRAME · 16:9")).toBeInTheDocument();
    rerender(<VideoCard video={video} onNavigate={vi.fn()} onDelete={vi.fn()} />);
    expect(screen.queryByText(/FRAME|SCREEN|WINDOW/)).toBeNull();
  });

  it("puts a master recording's capture tag on the line below the master tag", () => {
    render(
      <VideoCard
        video={{ ...video, capture: { mode: "area", width: 1280, height: 720, ratio: "16:9" } }}
        onNavigate={vi.fn()}
        onDelete={vi.fn()}
      />,
    );
    const stack = screen.getByText("Master · full quality").closest('[data-stacked="true"]');
    const capture = screen.getByText("FRAME · 16:9");
    expect(stack?.contains(capture)).toBe(true);
    expect(capture.closest('[data-stacked="true"] > *:not(:first-child)')).not.toBeNull();
  });

  it("marks a webcam recording's thumbnail pending until the bubble is composited (NIW2-845)", () => {
    const cam = { ...video, webcam: { startOffsetMs: 0 } } as LibraryVideo;
    const { container, rerender } = render(
      <VideoCard
        video={{ ...cam, thumbnailNeedsWebcam: true }}
        onNavigate={vi.fn()}
        onDelete={vi.fn()}
      />,
    );
    expect(container.querySelector("[data-webcam-thumbnail=pending]")).not.toBeNull();
    rerender(
      <VideoCard
        video={{ ...cam, thumbnailNeedsWebcam: false }}
        onNavigate={vi.fn()}
        onDelete={vi.fn()}
      />,
    );
    expect(container.querySelector("[data-webcam-thumbnail=done]")).not.toBeNull();
    rerender(<VideoCard video={video} onNavigate={vi.fn()} onDelete={vi.fn()} />);
    expect(container.querySelector("[data-webcam-thumbnail]")).toBeNull();
  });

  it("Export a copy opens Export without opening the card (NIW2-578, NIW2-585)", async () => {
    const onNavigate = vi.fn();
    const onPrepare = vi.fn();
    const { rerender } = render(
      <VideoCard video={video} onNavigate={onNavigate} onDelete={vi.fn()} onPrepare={onPrepare} />,
    );
    await userEvent.click(screen.getByRole("button", { name: "Export a copy" }));
    expect(onPrepare).toHaveBeenCalledOnce();
    expect(onNavigate).not.toHaveBeenCalled();
    rerender(<VideoCard video={video} onNavigate={onNavigate} onDelete={vi.fn()} />);
    expect(screen.queryByRole("button", { name: "Export a copy" })).toBeNull();
  });

  it("tags an original screenshot as the master and keeps its Screenshot badge", () => {
    render(
      <VideoCard
        video={{ ...video, kind: "screenshot", durationSeconds: 0 }}
        onNavigate={vi.fn()}
        onDelete={vi.fn()}
      />,
    );
    const master = screen.getByText("Master · full quality");
    const badge = screen.getByText("Screenshot");
    // The master tag takes its own line; the kind badge sits on the line below it, so a
    // narrow card stacks the tags instead of clipping the second one.
    const stack = master.closest('[data-stacked="true"]');
    expect(stack).not.toBeNull();
    expect(stack?.contains(badge)).toBe(true);
    expect(badge.closest('[data-stacked="true"] > *:not(:first-child)')).not.toBeNull();
  });

  it("tags an original as the master instead of a plain Recording badge (NIW2-585)", () => {
    const { rerender } = render(
      <VideoCard video={video} onNavigate={vi.fn()} onDelete={vi.fn()} />,
    );
    expect(screen.getByText("Master · full quality")).toBeInTheDocument();
    expect(screen.queryByText("Recording")).toBeNull();
    for (const notMaster of [
      { ...video, derivedFromAssetId: "src" },
      { ...video, kind: "screenshot" as const, derivedFromAssetId: "src" },
      { ...video, kind: "gif" as const, derivedFromAssetId: "src" },
    ]) {
      rerender(<VideoCard video={notMaster} onNavigate={vi.fn()} onDelete={vi.fn()} />);
      expect(screen.queryByText("Master · full quality")).toBeNull();
    }
  });

  it("tags a copy with where it is going instead of its kind", () => {
    const copy = { ...video, derivedFromAssetId: "src" };
    const { rerender } = render(
      <VideoCard video={copy} destination="youtube" onNavigate={vi.fn()} onDelete={vi.fn()} />,
    );
    expect(screen.getByText("For YouTube")).toHaveAttribute("data-destination", "youtube");
    expect(screen.queryByText("Recording")).toBeNull();
    // An original keeps the master tag whatever it is given.
    rerender(
      <VideoCard video={video} destination="github" onNavigate={vi.fn()} onDelete={vi.fn()} />,
    );
    expect(screen.getByText("Master · full quality")).toBeInTheDocument();
    expect(screen.queryByText("For GitHub")).toBeNull();
  });

  it("tags an Email copy as for email, not as an archive copy", () => {
    const copy = { ...video, derivedFromAssetId: "src" };
    render(<VideoCard video={copy} destination="email" onNavigate={vi.fn()} onDelete={vi.fn()} />);
    expect(screen.getByText("For email")).toHaveAttribute("data-destination", "email");
    expect(screen.queryByText("Archive copy")).toBeNull();
  });

  it("says an imported video was imported in the metadata line, not on the poster", () => {
    render(
      <VideoCard
        video={{ ...video, capture: { mode: "import", width: 1080, height: 1920, ratio: null } }}
        onNavigate={vi.fn()}
        onDelete={vi.fn()}
      />,
    );
    expect(screen.getByText(/· Imported$/)).toBeInTheDocument();
    expect(screen.queryByText("IMPORTED")).toBeNull();
  });

  it("shows the title and formatted size", () => {
    render(<VideoCard video={video} onNavigate={vi.fn()} onDelete={vi.fn()} />);
    expect(screen.getByText("My Recording")).toBeInTheDocument();
    expect(screen.getByText(/32 MB/)).toBeInTheDocument();
  });

  it("shows the availability label", () => {
    render(
      <VideoCard
        video={{ ...video, availability: "local-and-cloud" }}
        onNavigate={vi.fn()}
        onDelete={vi.fn()}
      />,
    );
    expect(screen.getByText("Local and cloud")).toBeInTheDocument();
  });

  it("renders the comparison line when the local copy has changes the cloud hasn't seen", () => {
    const { container } = render(
      <VideoCard
        video={{ ...video, availability: "local-and-cloud", comparison: "local-changes" }}
        onNavigate={vi.fn()}
        onDelete={vi.fn()}
      />,
    );
    expect(container.textContent).toMatch(/the cloud copy has not changed/i);
  });

  it("calls onDelete when the delete button is clicked", async () => {
    const onDelete = vi.fn();
    const onNavigate = vi.fn();
    render(<VideoCard video={video} onNavigate={onNavigate} onDelete={onDelete} />);

    await userEvent.click(screen.getByRole("button", { name: /delete/i }));
    expect(onDelete).toHaveBeenCalledOnce();
    expect(onNavigate).not.toHaveBeenCalled();
  });

  it("hides the delete action for a cloud-only item (nothing local to delete)", () => {
    render(
      <VideoCard
        video={{ ...video, id: null, availability: "cloud" }}
        onNavigate={vi.fn()}
        onDelete={vi.fn()}
      />,
    );
    expect(screen.queryByTitle("Delete")).toBeNull();
  });

  it("renders a duration for recordings", () => {
    const { container } = render(
      <VideoCard video={video} onNavigate={vi.fn()} onDelete={vi.fn()} />,
    );
    expect(container.textContent).toMatch(/\d:\d\d/); // e.g. 1:35
  });

  it("hides the duration for screenshots (no bogus 0:00)", () => {
    const { container } = render(
      <VideoCard
        video={{ ...video, kind: "screenshot", durationSeconds: 0 }}
        onNavigate={vi.fn()}
        onDelete={vi.fn()}
      />,
    );
    expect(container.textContent).not.toMatch(/\d:\d\d/);
  });

  it("shows the edit badge when given one", () => {
    render(
      <VideoCard video={video} badge="never-exported" onNavigate={vi.fn()} onDelete={vi.fn()} />,
    );
    expect(screen.getByText(/edited · not exported/i)).toBeInTheDocument();
  });
});

describe("VideoCard tags", () => {
  it("always shows the first tags, the rest as +N", () => {
    render(
      <VideoCard
        video={video}
        tags={["a", "b", "c", "d", "e"].map((name) => ({
          id: name,
          name,
          slug: name,
          color: "rose" as const,
          count: 1,
        }))}
        onNavigate={vi.fn()}
        onDelete={vi.fn()}
      />,
    );
    const list = screen.getByRole("list", { name: "Tags" });
    expect([...list.querySelectorAll("li")].map((li) => li.textContent)).toEqual([
      "a",
      "b",
      "c",
      "+2",
    ]);
  });

  it("opens the tag panel from its own button without navigating", async () => {
    const onNavigate = vi.fn();
    const onTags = vi.fn();
    render(<VideoCard video={video} onNavigate={onNavigate} onDelete={vi.fn()} onTags={onTags} />);
    await userEvent.click(screen.getByTitle("Tags"));
    expect(onTags).toHaveBeenCalledOnce();
    expect(onNavigate).not.toHaveBeenCalled();
  });
});

describe("VideoCard keyboard and select mode (PR 479)", () => {
  it("Enter on a control inside the card does not open the card", () => {
    const onNavigate = vi.fn();
    render(
      <VideoCard
        video={video}
        onNavigate={onNavigate}
        onDelete={vi.fn()}
        moveMenu={<button type="button">menu</button>}
      />,
    );
    fireEvent.keyDown(screen.getByRole("button", { name: "menu" }), { key: "Enter" });
    fireEvent.keyDown(screen.getByRole("button", { name: "menu" }), { key: " " });
    expect(onNavigate).not.toHaveBeenCalled();
  });

  it("Enter on the card itself still opens it", () => {
    const onNavigate = vi.fn();
    const { container } = render(
      <VideoCard video={video} onNavigate={onNavigate} onDelete={vi.fn()} />,
    );
    fireEvent.keyDown(container.firstElementChild!, { key: "Enter" });
    expect(onNavigate).toHaveBeenCalledOnce();
  });

  it("in select mode the card says whether it is checked", () => {
    const selection = { checked: true, disabledReason: null, label: "Select", onToggle: vi.fn() };
    const { container, rerender } = render(
      <VideoCard video={video} onNavigate={vi.fn()} onDelete={vi.fn()} selection={selection} />,
    );
    expect(container.firstElementChild).toHaveAttribute("aria-pressed", "true");
    rerender(
      <VideoCard
        video={video}
        onNavigate={vi.fn()}
        onDelete={vi.fn()}
        selection={{ ...selection, checked: false, disabledReason: "cloud" }}
      />,
    );
    expect(container.firstElementChild).toHaveAttribute("aria-pressed", "false");
    expect(container.firstElementChild).toHaveAttribute("aria-disabled", "true");
  });
});

describe("VideoCard Transcribe button (NIW2-818)", () => {
  afterEach(() => {
    window.electronAPI = realElectronApi;
  });

  it("shows nothing where the engine cannot run", async () => {
    const getStatus = stubTranscriptionStatus("ready", {
      status: "unavailable",
      reason: "unsupported-platform",
    });
    render(<VideoCard video={video} onNavigate={vi.fn()} onDelete={vi.fn()} />);
    await waitFor(() => expect(getStatus).toHaveBeenCalled());
    await act(async () => {});
    expect(screen.queryByRole("button", { name: "Transcribe" })).toBeNull();
  });

  it("offers Transcribe on a local recording, in its catalog area", async () => {
    stubTranscriptionStatus("ready");
    const { container } = render(
      <VideoCard video={video} onNavigate={vi.fn()} onDelete={vi.fn()} />,
    );
    expect(await screen.findByRole("button", { name: "Transcribe" })).toBeInTheDocument();
    expect(container.querySelector('[data-ui-area="library.videoCardTranscribe"]')).not.toBeNull();
  });

  it("clicking Transcribe does not open the item", async () => {
    stubTranscriptionStatus("missing");
    const onNavigate = vi.fn();
    render(<VideoCard video={video} onNavigate={onNavigate} onDelete={vi.fn()} />);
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
    stubTranscriptionStatus("ready");
    render(<VideoCard video={{ ...video, ...over }} onNavigate={vi.fn()} onDelete={vi.fn()} />);
    await act(async () => {});
    expect(screen.queryByRole("button", { name: "Transcribe" })).toBeNull();
  });

  it("shows a Transcribed badge for a video that already has a transcript", async () => {
    stubTranscriptionStatus("ready");
    render(
      <VideoCard video={{ ...video, transcribedAt: 5 }} onNavigate={vi.fn()} onDelete={vi.fn()} />,
    );
    expect(await screen.findByTestId("transcribe-done")).toHaveTextContent("Transcribed");
  });
});
