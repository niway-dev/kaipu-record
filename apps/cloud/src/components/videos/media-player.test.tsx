import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { envelope, orpcError } from "@/test/fixtures/account";
import { renderWithProviders } from "@/test/render";

const mocks = vi.hoisted(() => ({ downloadUrl: vi.fn() }));
vi.mock("@/lib/api-client", () => ({ client: { cloud: mocks } }));

import { MediaPlayer, RENEW_COOLDOWN_MS } from "./media-player";

const FIRST = "https://bucket.example/video.mp4?signature=first";
const SECOND = "https://bucket.example/video.mp4?signature=second";
const THIRD = "https://bucket.example/video.mp4?signature=third";

const signed = (downloadUrl: string) =>
  envelope({ downloadUrl, expiresAt: "2026-10-11T12:10:00Z" });

// jsdom plays nothing: these stand in for the element's own playback.
let play: ReturnType<typeof vi.fn>;
let load: ReturnType<typeof vi.fn>;

beforeEach(() => {
  onSessionExpired.mockClear();
  mocks.downloadUrl.mockReset();
  mocks.downloadUrl.mockResolvedValue(signed(SECOND));
  play = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue() as never;
  load = vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {}) as never;
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const onSessionExpired = vi.fn();

const renderPlayer = (kind: "recording" | "screenshot" = "recording") =>
  renderWithProviders(
    <MediaPlayer
      assetId="asset-1"
      kind={kind}
      title="Standup demo"
      initialUrl={FIRST}
      onSessionExpired={onSessionExpired}
    />,
  );

const video = () => screen.getByLabelText<HTMLVideoElement>("Standup demo");

function playingAt(element: HTMLVideoElement, seconds: number, paused = false) {
  element.currentTime = seconds;
  Object.defineProperty(element, "paused", { configurable: true, get: () => paused });
}

describe("MediaPlayer", () => {
  it("plays the signed address with the browser's controls and no crossorigin", () => {
    renderPlayer();
    expect(video().getAttribute("src")).toBe(FIRST);
    expect(video().controls).toBe(true);
    expect(video().getAttribute("preload")).toBe("metadata");
    expect(video().hasAttribute("crossorigin")).toBe(false);
    expect(mocks.downloadUrl).not.toHaveBeenCalled();
  });

  it("asks for a new address on an error and resumes at the same second", async () => {
    renderPlayer();
    playingAt(video(), 754);
    fireEvent.error(video());

    await waitFor(() => expect(video().getAttribute("src")).toBe(SECOND));
    expect(mocks.downloadUrl).toHaveBeenCalledExactlyOnceWith({ assetId: "asset-1" });
    expect(load).toHaveBeenCalled();
    // The reload rewinds to 0; neither that nor its time updates may replace the saved place.
    video().currentTime = 0;
    fireEvent.timeUpdate(video());
    fireEvent.loadedMetadata(video());
    expect(video().currentTime).toBe(754);
    expect(play).toHaveBeenCalledTimes(1);
  });

  it("stays paused after the renewal when it was paused", async () => {
    renderPlayer();
    playingAt(video(), 30, true);
    fireEvent.error(video());
    await waitFor(() => expect(video().getAttribute("src")).toBe(SECOND));
    fireEvent.loadedMetadata(video());
    expect(video().currentTime).toBe(30);
    expect(play).not.toHaveBeenCalled();
  });

  it("says the video cannot be played when the new address fails too, and can retry", async () => {
    renderPlayer();
    fireEvent.error(video());
    await waitFor(() => expect(video().getAttribute("src")).toBe(SECOND));
    fireEvent.error(video());

    expect(await screen.findByText("This video couldn't be played.")).toBeTruthy();
    expect(screen.queryByLabelText("Standup demo")).toBeNull();
    expect(mocks.downloadUrl).toHaveBeenCalledTimes(1);

    mocks.downloadUrl.mockResolvedValue(signed(THIRD));
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(video().getAttribute("src")).toBe(THIRD));
  });

  it("renews again when a later address expires in its turn", async () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
    renderPlayer();
    fireEvent.error(video());
    await waitFor(() => expect(video().getAttribute("src")).toBe(SECOND));
    fireEvent.loadedMetadata(video());

    now.mockReturnValue(1_000_000 + RENEW_COOLDOWN_MS + 1);
    mocks.downloadUrl.mockResolvedValue(signed(THIRD));
    playingAt(video(), 900);
    fireEvent.error(video());
    await waitFor(() => expect(video().getAttribute("src")).toBe(THIRD));
    fireEvent.loadedMetadata(video());
    expect(video().currentTime).toBe(900);
  });

  it("says so when a new address cannot be had", async () => {
    mocks.downloadUrl.mockRejectedValue(orpcError(503));
    renderPlayer();
    await act(async () => {
      fireEvent.error(video());
    });
    expect(await screen.findByText("This video couldn't be played.")).toBeTruthy();
  });

  it("shows a screenshot as an image and renews it the same way", async () => {
    renderPlayer("screenshot");
    const image = () => screen.getByRole<HTMLImageElement>("img", { name: "Standup demo" });
    expect(image().getAttribute("src")).toBe(FIRST);
    fireEvent.error(image());
    await waitFor(() => expect(image().getAttribute("src")).toBe(SECOND));
    fireEvent.error(image());
    expect(await screen.findByText("This screenshot couldn't be shown.")).toBeTruthy();
  });

  it("reports an ended session instead of offering a retry that cannot work", async () => {
    mocks.downloadUrl.mockRejectedValue(orpcError(401));
    renderPlayer();
    fireEvent.error(video());
    await waitFor(() => expect(onSessionExpired).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  });
});
