import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LocalRecording } from "@shared/types/library-storage";
import { dismissToast, getToasts } from "@renderer/ui/toast-store";
import { SESSION_BEFORE_WEBCAM } from "@renderer/features/video-editor/session-before-webcam.fixture";
import { serializeSession } from "@renderer/features/video-editor/session";
import { initialScene } from "@renderer/features/video-editor/scene";
import { resetSettingsStoreForTests } from "@renderer/features/settings/settings-store";
import { AUTOSAVE_DEBOUNCE_MS } from "@renderer/features/video-editor/use-session-autosave";
import { TRACK_KEYS } from "@renderer/features/video-editor/tracks";
import { WEBCAM_DEFAULTS } from "@renderer/features/video-editor/webcam/webcam-model";
import { setHeaderActionsElement } from "@renderer/features/workspaces/header-slot";
import {
  toolForShortcut,
  VideoEditorLoader,
  VideoEditorPage,
  type VideoEditorSource,
} from "./video-editor-page";

/** jsdom's <video> never decodes real media, so videoWidth/videoHeight default to
 *  0 — the same "still loading" state handleExport's metadata guard refuses to
 *  export from. Tests that need export to actually start (post-export navigation,
 *  keydown-gate setup) override this; tests of the guard itself rely on the jsdom
 *  default. */
function stubDecodedVideoSize(width: number, height: number): void {
  Object.defineProperty(HTMLVideoElement.prototype, "videoWidth", {
    configurable: true,
    get: () => width,
  });
  Object.defineProperty(HTMLVideoElement.prototype, "videoHeight", {
    configurable: true,
    get: () => height,
  });
}

// `useVideoExport`'s own worker/IPC pipeline is exercised in its own test suite
// (use-video-export.test.ts). Here we only care about the page's wiring around it —
// specifically that a successful export's onSaved doesn't trip the dirty-edit
// useBlocker — so the hook is replaced with a controllable stub whose `start` drives
// onSaved directly, without spinning up a fake Worker.
const startExport = vi.fn(
  async (args: { onSaved: (recording: LocalRecording) => void | Promise<void> }): Promise<void> => {
    await args.onSaved({
      id: "new-rec",
      assetId: "00000000-0000-0000-0000-000000000001",
      kind: "recording",
      title: "My recording (editado)",
      filePath: "/vault/new-rec.mp4",
      createdAt: 1_700_000_000_000,
      sizeBytes: 100,
      durationSeconds: 10,
      thumbnailUrl: null,
      derivedFromAssetId: null,
      sourceVideoAssetId: null,
      sourceTimeSeconds: null,
      contentSha256: null,
    });
  },
);
vi.mock("@renderer/features/video-editor/export/use-video-export", () => ({
  useVideoExport: () => ({
    status: "idle",
    fraction: 0,
    error: null,
    start: startExport,
    cancel: vi.fn(),
  }),
}));

// The worker pipeline behind a frame capture has its own suite (use-still-capture.test.ts);
// here only the page's wiring around it matters, so the hook is a controllable stub.
const stillCapture = vi.hoisted(() => ({
  capture: vi.fn(),
  busy: false,
}));
vi.mock("@renderer/features/video-editor/export/use-still-capture", () => ({
  useStillCapture: () => ({ capture: stillCapture.capture, busy: stillCapture.busy }),
}));

// The page reads `timeline-levels` from `analytics/use-flag` itself (the panels read it from the
// analytics index mocked below). Off by default, so every other test sees the page as shipped;
// the Add recording tests (NIW2-782) switch it on and put it back.
const levelsFlag = vi.hoisted(() => ({ on: false }));
// A test that switches the flag on must not leak it into the next one.
afterEach(() => {
  levelsFlag.on = false;
});
vi.mock("@renderer/features/analytics/use-flag", () => ({
  useFlag: (name: string) => (name === "timeline-levels" ? levelsFlag.on : false),
}));

// The page reports one product event for the speed button. The real client is a no-op
// without PostHog; spying on it lets the tests pin the name and the payload.
const captureEventSpy = vi.hoisted(() => vi.fn());
vi.mock("@renderer/features/analytics", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@renderer/features/analytics")>()),
  captureEvent: captureEventSpy,
  // Add to timeline is behind the timeline-levels flag (NIW2-772); the wiring tests need it on.
  // The panel's own tests pin the button hidden with the flag off.
  useFlag: (name: string) => name === "timeline-levels",
}));

// The Transcript panel (NIW2-818) and its rail button show where the engine can run (a test
// stubs `getTranscriptionStatus`), or where a transcript already exists (`transcriptFile`). Its
// own states are pinned in transcript-panel.test.tsx, so here its data hooks answer "nothing
// to show yet" and the page tests only watch which panel owns the right column.
const transcriptFile = vi.hoisted(() => ({ state: "none" as "none" | "ready" }));
vi.mock("@renderer/features/transcription/use-transcript", () => ({
  useTranscript: () => ({
    state: transcriptFile.state,
    transcript: null,
    stale: false,
    refresh: async () => {},
  }),
}));
vi.mock("@renderer/features/transcription/use-transcribe-control", () => ({
  useTranscribeControl: () => ({
    state: { kind: "idle" },
    start: async () => null,
    cancel: () => {},
    offer: {
      status: null,
      failures: {},
      refresh: async () => {},
      download: async () => {},
      cancel: async () => {},
      remove: async () => {},
    },
  }),
}));

/** The engine status the page reads; the shared test setup answers "unavailable". */
function stubTranscriptionAvailability(available: boolean): void {
  window.electronAPI.getTranscriptionStatus = async () => ({
    availability: available
      ? { status: "available" as const }
      : { status: "unavailable" as const, reason: "unsupported-platform" as const },
    defaultModelId: "parakeet-tdt-0.6b-v3-int8",
    models: [],
    job: null,
  });
}
const realGetTranscriptionStatus = window.electronAPI.getTranscriptionStatus;
afterEach(() => {
  window.electronAPI.getTranscriptionStatus = realGetTranscriptionStatus;
  transcriptFile.state = "none";
});

// Thumbnails never decode in jsdom (no WebCodecs); spying on the hook lets the webcam tests
// pin which file and offset the webcam lane's filmstrip is decoded from.
const thumbnailCalls = vi.hoisted(() => [] as unknown[][]);
vi.mock("@renderer/features/video-editor/use-source-thumbnails", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@renderer/features/video-editor/use-source-thumbnails")
  >()),
  useSourceThumbnails: (...args: unknown[]) => {
    thumbnailCalls.push(args);
    return [];
  },
  useCompanionThumbnails: (...args: unknown[]) => {
    thumbnailCalls.push(args);
    return { thumbnails: [], covered: null };
  },
}));

// jsdom's Image never fires onload for blob: URLs (no real image decoding) — the
// slide asset store's put() would hang forever without a controllable fake. Same
// approach as slide-assets.test.ts.
const FIXTURE_W = 640;
const FIXTURE_H = 480;

class FakeImage {
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  naturalWidth = 0;
  naturalHeight = 0;
  private _src = "";

  get src(): string {
    return this._src;
  }

  set src(value: string) {
    this._src = value;
    queueMicrotask(() => {
      this.naturalWidth = FIXTURE_W;
      this.naturalHeight = FIXTURE_H;
      this.onload?.();
    });
  }
}

const SOURCE: VideoEditorSource = {
  id: "rec-1",
  assetId: "asset-1",
  title: "My recording",
  durationSeconds: 30,
};

// Main holds the item under its current id before the editor loads anything (NIW2-560).
// The title bar's actions slot stands in for the shell's (NIW2-619): the editor renders
// undo, split, Export… into it, so without one those buttons would not exist here.
let headerActions: HTMLElement;
beforeEach(() => {
  window.electronAPI.acquireEditorSession = async () => SOURCE.id;
  headerActions = document.createElement("div");
  headerActions.dataset.testid = "header-actions";
  document.body.appendChild(headerActions);
  setHeaderActionsElement(headerActions);
});
afterEach(() => {
  setHeaderActionsElement(null);
  headerActions.remove();
});

/** The timeline blocks: the lane labels are guide buttons too (NIW2-679), not segments. */
const BLOCK_BUTTONS = 'button:not([class*="_laneGuide_"])';

function renderEditor(source: VideoEditorSource = SOURCE) {
  const router = createMemoryRouter(
    [
      { path: "/", element: <VideoEditorLoader source={source} /> },
      { path: "/library/:assetId", element: <div>library-detail</div> },
    ],
    { initialEntries: ["/"] },
  );
  render(<RouterProvider router={router} />);
  return router;
}

async function waitForEditorLoaded(): Promise<HTMLElement> {
  // VideoEditorLoader runs an async session IPC call before rendering the real editor —
  // wait for the footer (which only appears after the load resolves) rather than
  // querying it synchronously, which would race the Promise.
  await waitFor(() => {
    expect(document.querySelector("footer")).not.toBeNull();
  });
  // A real browser reports the opened recording's decoded size with `loadedmetadata`, and the page
  // keeps it as state (features/video-editor-timeline: never read off whichever element is on
  // screen). jsdom decodes
  // nothing, so report it the way the browser would: with the size the test stubbed (0 = unknown,
  // which the stage ignores).
  const opened = document.querySelector("video");
  if (opened) fireEvent.loadedMetadata(opened);
  return document.querySelector("footer")!;
}

/**
 * Press an editor shortcut until the page reacts to it.
 *
 * The footer `waitForEditorLoaded` waits for appears on the commit that renders the
 * editor; the page registers its `keydown` listener in a `useEffect` of that same
 * component, which runs a moment AFTER the commit. A key fired in that gap reaches
 * no listener and is lost. On a fast machine the gap is never hit; on a GitHub
 * runner it was, and "arming the Box tool (R)" waited 10 s for a panel the dropped
 * key never opened. Re-pressing inside `waitFor` closes the gap — every shortcut
 * used this way is idempotent (R arms Box again; it does not toggle it off).
 */
async function pressUntil(key: string, assertion: () => void): Promise<void> {
  await waitFor(() => {
    fireEvent.keyDown(window, { key });
    assertion();
  });
}

// The two bridge methods `seedCapture` replaces, put back after every test.
const bridgeBeforeSlide: {
  listLibraryItems?: typeof window.electronAPI.listLibraryItems;
  readScreenshotBytes?: typeof window.electronAPI.readScreenshotBytes;
} = {};
afterEach(() => {
  if (bridgeBeforeSlide.listLibraryItems) {
    window.electronAPI.listLibraryItems = bridgeBeforeSlide.listLibraryItems;
  }
  if (bridgeBeforeSlide.readScreenshotBytes) {
    window.electronAPI.readScreenshotBytes = bridgeBeforeSlide.readScreenshotBytes;
  }
  bridgeBeforeSlide.listLibraryItems = undefined;
  bridgeBeforeSlide.readScreenshotBytes = undefined;
});

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);

/**
 * Seed one capture of this video whose PNG bytes are `bytes`. The only way to put an image
 * on the timeline is a capture's Add from Library (NIW2-768, NIW2-829); the editor must be mounted
 * AFTER this runs, because it reads the captures list when it opens.
 */
function seedCapture(bytes: Uint8Array, id = "cap-1"): ReturnType<typeof vi.fn> {
  bridgeBeforeSlide.listLibraryItems ??= window.electronAPI.listLibraryItems;
  bridgeBeforeSlide.readScreenshotBytes ??= window.electronAPI.readScreenshotBytes;
  const read = vi.fn(async () => bytes.buffer.slice(0) as ArrayBuffer);
  window.electronAPI.readScreenshotBytes = read as never;
  window.electronAPI.listLibraryItems = vi.fn(async () => ({
    items: [
      {
        assetId: id,
        kind: "screenshot",
        title: "frame",
        createdAt: 1,
        durationSeconds: 0,
        derivedFromAssetId: null,
        sourceVideoAssetId: SOURCE.assetId,
        sourceTimeSeconds: 3,
        local: { id, thumbnailUrl: `kaipu-media://screenshot/${id}` },
      },
    ],
    vaultError: null,
    catalogVerifiedAt: null,
  })) as never;
  return read;
}

const ADD_BUTTON =
  /^Add (over the video|before this clip|after this clip|at the start|at the end)$/;

/** Picks a destination through the Add button's menu (it closes itself and does not add). */
function chooseDestination(root: Pick<typeof screen, "getByRole">, label: RegExp): void {
  const arrow = root.getByRole("button", { name: "Choose where it goes" });
  if (arrow.getAttribute("aria-expanded") !== "true") fireEvent.click(arrow);
  fireEvent.click(root.getByRole("menuitemradio", { name: label }));
}

/**
 * Opens Captures (if closed), presses the first capture's Add from Library, and adds it to the
 * sequence at the start (a 5 s image slide). The button opens the modal on Screenshots with
 * that capture selected (NIW2-829); the modal exists only with `timeline-levels` on, and the
 * page reads the flag on its next render, which the click on Captures or the button causes.
 */
async function addCaptureAsSlide(): Promise<void> {
  levelsFlag.on = true;
  if (!screen.queryByTestId("captures-panel")) {
    fireEvent.click(screen.getByRole("button", { name: "Captures" }));
  }
  fireEvent.click(await screen.findByRole("button", { name: "Add from Library…" }));
  const dialog = await screen.findByRole("alertdialog", { name: "Add from Library" });
  await within(dialog).findByRole("button", { name: "Choose where it goes" });
  chooseDestination(within(dialog), /^At the start/);
  fireEvent.click(within(dialog).getByRole("button", { name: ADD_BUTTON }));
}

/** Closes Add from Library, which stays open after an add. */
async function closeAddFromLibrary(): Promise<void> {
  fireEvent.click(screen.getByRole("button", { name: "Close Add from Library" }));
  await waitFor(() =>
    expect(screen.queryByRole("alertdialog", { name: "Add from Library" })).toBeNull(),
  );
}

/** Adds an image slide through a seeded capture — the simplest way to produce one undoable
 *  commit, which is what makes `controller.dirty` true. The editor must already be mounted
 *  with a capture seeded (`seedCapture` before `renderEditor`). */
async function makeDirty(footer: HTMLElement): Promise<void> {
  await addCaptureAsSlide();
  await waitFor(() => {
    expect(footer.querySelectorAll(BLOCK_BUTTONS)).toHaveLength(2);
  });
  await closeAddFromLibrary();
  // Back to the inspector the tests that follow expect.
  fireEvent.click(screen.getByRole("button", { name: "Close captures" }));
}

/**
 * "Export" opens the export sheet (NIW2-217); its primary "Export ~N MB" runs the MP4
 * export. When the metadata guard refuses, no sheet opens and only the first click happens.
 */
function clickExportVideo(): void {
  fireEvent.click(screen.getByRole("button", { name: "Export" }));
  const sheet = screen.queryByRole("alertdialog");
  if (sheet) fireEvent.click(within(sheet).getByRole("button", { name: /^Export( |$)/ }));
}

describe("VideoEditorPage — legacy /video-editor redirect", () => {
  const renderLegacy = (state: unknown) => {
    const router = createMemoryRouter(
      [
        { path: "/video-editor", element: <VideoEditorPage /> },
        { path: "/editor", element: <div>editor-home</div> },
        { path: "/editor/video/:assetId", element: <div>editor-video</div> },
      ],
      { initialEntries: [{ pathname: "/video-editor", state }] },
    );
    render(<RouterProvider router={router} />);
    return router;
  };

  it("lands an old navigation that carries the recording on its editor URL", () => {
    const router = renderLegacy(SOURCE);
    expect(screen.getByText("editor-video")).not.toBeNull();
    expect(router.state.location.pathname).toBe("/editor/video/asset-1");
  });

  it("sends a stateless (or unusable) navigation to the Editor home", () => {
    renderLegacy({ ...SOURCE, durationSeconds: 0 });
    expect(screen.getByText("editor-home")).not.toBeNull();
  });
});

describe("VideoEditorLoader — editor hold (NIW2-560)", () => {
  afterEach(() => {
    window.electronAPI.closeEditorSession = () => {};
  });

  it("loads nothing before main acknowledges the hold, then loads under the current id", async () => {
    let acknowledge!: (id: string) => void;
    window.electronAPI.acquireEditorSession = vi.fn(
      () => new Promise<string | null>((resolve) => (acknowledge = resolve)),
    );
    const loadSession = vi.fn(async () => null);
    const loadTrack = vi.fn(async () => null);
    window.electronAPI.loadVideoEditSession = loadSession;
    window.electronAPI.loadCursorTrack = loadTrack;
    const close = vi.fn();
    window.electronAPI.closeEditorSession = close;

    const { unmount } = render(
      <RouterProvider
        router={createMemoryRouter([{ path: "/", element: <VideoEditorLoader source={SOURCE} /> }])}
      />,
    );
    await waitFor(() =>
      expect(window.electronAPI.acquireEditorSession).toHaveBeenCalledWith("asset-1"),
    );
    expect(loadSession).not.toHaveBeenCalled();
    expect(loadTrack).not.toHaveBeenCalled();

    // A rename moved the file while the editor was opening.
    await act(async () => acknowledge("Renamed clip"));
    await waitFor(() => expect(loadSession).toHaveBeenCalledWith("Renamed clip"));
    expect(loadTrack).toHaveBeenCalledWith("Renamed clip");
    unmount();
    expect(close).toHaveBeenCalledWith("Renamed clip");
  });
});

describe("VideoEditorLoader — item no longer available (NIW2-560)", () => {
  it.each([
    ["main answers null (deleted; another item took its name)", async () => null],
    [
      "the acquisition rejects",
      async () => {
        throw new Error("ipc down");
      },
    ],
  ])("never loads under the route's id when %s", async (_label, acquire) => {
    window.electronAPI.acquireEditorSession = vi.fn(acquire) as never;
    const loadSession = vi.fn(async () => null);
    const loadTrack = vi.fn(async () => null);
    window.electronAPI.loadVideoEditSession = loadSession;
    window.electronAPI.loadCursorTrack = loadTrack;
    const router = createMemoryRouter(
      [
        { path: "/", element: <VideoEditorLoader source={SOURCE} /> },
        { path: "/library", element: <div>library-page</div> },
      ],
      { initialEntries: ["/"] },
    );
    render(<RouterProvider router={router} />);

    expect(await screen.findByText(/no longer in your library/i)).toBeInTheDocument();
    expect(loadSession).not.toHaveBeenCalled();
    expect(loadTrack).not.toHaveBeenCalled();
    expect(document.querySelector("footer")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /back to library/i }));
    expect(await screen.findByText("library-page")).toBeInTheDocument();
  });
});

describe("VideoEditorLoader — an identity two files claim (NIW2-560)", () => {
  it("says the item is claimed twice instead of 'no longer in your library', and loads nothing", async () => {
    window.electronAPI.acquireEditorSession = vi.fn(async () => {
      throw new Error("Error invoking remote method: vault-ambiguous-identity: 2 local items");
    }) as never;
    const loadSession = vi.fn(async () => null);
    window.electronAPI.loadVideoEditSession = loadSession;
    render(
      <RouterProvider
        router={createMemoryRouter([
          { path: "/", element: <VideoEditorLoader source={SOURCE} /> },
          { path: "/library", element: <div>library-page</div> },
        ])}
      />,
    );
    expect(await screen.findByText(/two files in your folder/i)).toBeInTheDocument();
    expect(screen.queryByText(/no longer in your library/i)).toBeNull();
    expect(loadSession).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: /back to library/i })).toBeInTheDocument();
  });
});

describe("VideoEditorLoader — a project that cannot be read opens read-only (NIW2-912)", () => {
  // The tests replace bridge calls; the rest of the file expects the shared fakes back.
  const originals = {
    acquire: window.electronAPI.acquireEditorSession,
    track: window.electronAPI.loadCursorTrack,
    session: window.electronAPI.loadVideoEditSession,
    save: window.electronAPI.saveVideoEditSession,
  };
  afterEach(() => {
    window.electronAPI.acquireEditorSession = originals.acquire;
    window.electronAPI.loadCursorTrack = originals.track;
    window.electronAPI.loadVideoEditSession = originals.session;
    window.electronAPI.saveVideoEditSession = originals.save;
  });

  const BANNER = /this project is read-only/i;

  async function withFastDebounce(run: () => Promise<void>): Promise<void> {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      await run();
    } finally {
      vi.useRealTimers();
    }
  }

  it("a pointer track that cannot be read opens read-only: banner, disabled tools, nothing saved", () =>
    withFastDebounce(async () => {
      window.electronAPI.acquireEditorSession = vi.fn(async () => SOURCE.id) as never;
      window.electronAPI.loadCursorTrack = vi.fn(async () => {
        throw new Error("Error invoking remote method: EvictedFileError: Not downloaded");
      });
      window.electronAPI.loadVideoEditSession = vi.fn(async () => null);
      const save = vi.fn(async () => {});
      window.electronAPI.saveVideoEditSession = save;

      renderEditor();
      const footer = await waitForEditorLoaded();

      expect(await screen.findByText(BANNER)).toBeInTheDocument();
      expect(screen.queryByText(/no longer in your library/i)).toBeNull();
      expect(footer).toHaveAttribute("inert");
      expect(
        document.querySelector('[role="toolbar"][aria-orientation="vertical"]'),
      ).toHaveAttribute("inert");
      // Split is a transport control, not a read-only one: it must change nothing.
      fireEvent.click(screen.getByRole("button", { name: "Forward" }));
      await waitFor(() => expect(screen.getByText("0:05.0 / 0:30.0")).toBeInTheDocument());
      fireEvent.click(screen.getByRole("button", { name: "Split here" }));
      expect(footer.querySelectorAll(BLOCK_BUTTONS)).toHaveLength(1);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(AUTOSAVE_DEBOUNCE_MS + 100);
      });
      expect(save).not.toHaveBeenCalled();
    }));

  it("a read-only editor ignores the edit shortcuts: no tool is armed", async () => {
    window.electronAPI.acquireEditorSession = vi.fn(async () => SOURCE.id) as never;
    window.electronAPI.loadCursorTrack = vi.fn(async () => {
      throw new Error("Error invoking remote method: EvictedFileError: Not downloaded");
    });
    window.electronAPI.loadVideoEditSession = vi.fn(async () => null);

    renderEditor();
    await waitForEditorLoaded();
    await screen.findByText(BANNER);

    fireEvent.keyDown(window, { key: "r" });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(screen.getByRole("button", { name: "Box" }).className).not.toMatch(/toolActive/);
  });

  it("a saved edit that does not parse says it cannot be loaded, not that files are in the cloud", async () => {
    window.electronAPI.acquireEditorSession = vi.fn(async () => SOURCE.id) as never;
    window.electronAPI.loadCursorTrack = vi.fn(async () => null);
    window.electronAPI.loadVideoEditSession = vi.fn(async () => ({
      sessionJson: "{ this is not a project",
      assets: [],
    }));

    renderEditor();
    await waitForEditorLoaded();

    expect(await screen.findByText(/saved edit could not be loaded/i)).toBeInTheDocument();
    expect(screen.queryByText(/only in the cloud/i)).toBeNull();
  });

  it("a project that cannot be read opens read-only on a blank scene, never as a new project", () =>
    withFastDebounce(async () => {
      window.electronAPI.acquireEditorSession = vi.fn(async () => SOURCE.id) as never;
      window.electronAPI.loadCursorTrack = vi.fn(async () => null);
      window.electronAPI.loadVideoEditSession = vi.fn(async () => {
        throw new Error("vault-edit-project-unavailable: could not be read");
      });
      const save = vi.fn(async () => {});
      window.electronAPI.saveVideoEditSession = save;

      renderEditor();
      const footer = await waitForEditorLoaded();

      expect(await screen.findByText(BANNER)).toBeInTheDocument();
      expect(footer).toHaveAttribute("inert");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(AUTOSAVE_DEBOUNCE_MS + 100);
      });
      expect(save).not.toHaveBeenCalled();
    }));

  it("a project file that does not parse opens read-only, never as a new project (round 11 Z3)", () =>
    withFastDebounce(async () => {
      window.electronAPI.acquireEditorSession = vi.fn(async () => SOURCE.id) as never;
      window.electronAPI.loadCursorTrack = vi.fn(async () => null);
      window.electronAPI.loadVideoEditSession = vi.fn(async () => ({
        sessionJson: "{ this is not a project",
        assets: [],
      }));
      const save = vi.fn(async () => {});
      window.electronAPI.saveVideoEditSession = save;

      renderEditor();
      const footer = await waitForEditorLoaded();

      expect(await screen.findByText(BANNER)).toBeInTheDocument();
      expect(footer).toHaveAttribute("inert");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(AUTOSAVE_DEBOUNCE_MS + 100);
      });
      expect(save).not.toHaveBeenCalled();
    }));

  it("a project whose slide image is missing opens read-only, so the dropped slide is never saved over it (round 11 Z3)", () =>
    withFastDebounce(async () => {
      window.electronAPI.acquireEditorSession = vi.fn(async () => SOURCE.id) as never;
      window.electronAPI.loadCursorTrack = vi.fn(async () => null);
      window.electronAPI.loadVideoEditSession = vi.fn(async () => ({
        sessionJson: serializeSession({
          ...initialScene(30),
          items: [
            { id: "clip-1", kind: "clip" as const, sourceStart: 0, sourceEnd: 30 },
            {
              id: "slide-1",
              kind: "slide" as const,
              assetId: "slide-asset-gone",
              duration: 2,
              naturalWidth: 100,
              naturalHeight: 100,
            },
          ],
        }),
        assets: [],
      }));
      const save = vi.fn(async () => {});
      window.electronAPI.saveVideoEditSession = save;

      renderEditor();
      const footer = await waitForEditorLoaded();

      expect(await screen.findByText(BANNER)).toBeInTheDocument();
      expect(footer).toHaveAttribute("inert");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(AUTOSAVE_DEBOUNCE_MS + 100);
      });
      expect(save).not.toHaveBeenCalled();
    }));

  it("Capture frame is disabled in a read-only editor and enabled in an editable one (round 11 #24)", async () => {
    stubDecodedVideoSize(1280, 720);
    try {
      renderEditor();
      await waitForEditorLoaded();
      await waitFor(() =>
        expect(screen.getByRole("button", { name: "Capture frame" })).toBeEnabled(),
      );
      cleanup();

      window.electronAPI.acquireEditorSession = vi.fn(async () => SOURCE.id) as never;
      window.electronAPI.loadCursorTrack = vi.fn(async () => {
        throw new Error("Error invoking remote method: EvictedFileError: Not downloaded");
      });
      renderEditor();
      await waitForEditorLoaded();
      expect(await screen.findByText(BANNER)).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Capture frame" })).toBeDisabled();
    } finally {
      stubDecodedVideoSize(0, 0);
    }
  });

  it("a readable project has no banner and is editable", async () => {
    renderEditor();
    const footer = await waitForEditorLoaded();
    expect(screen.queryByText(BANNER)).toBeNull();
    expect(footer).not.toHaveAttribute("inert");
  });

  it("a save the folder refuses turns the editor read-only, keeps the edit on screen and still warns on leaving", () =>
    withFastDebounce(async () => {
      const save = vi.fn(async () => {
        throw new Error("vault-edit-project-unavailable vault-edit-project-cloud-only: not saved");
      });
      window.electronAPI.saveVideoEditSession = save;
      const router = renderEditor();
      const footer = await waitForEditorLoaded();
      expect(footer.querySelectorAll(BLOCK_BUTTONS)).toHaveLength(1);
      fireEvent.click(screen.getByRole("button", { name: "Forward" }));
      await waitFor(() => expect(screen.getByText("0:05.0 / 0:30.0")).toBeInTheDocument());
      fireEvent.click(screen.getByRole("button", { name: "Split here" }));
      await waitFor(() => expect(footer.querySelectorAll(BLOCK_BUTTONS)).toHaveLength(2));

      expect(
        await screen.findByText(/recent changes could not be saved/i, {}, { timeout: 4000 }),
      ).toBeInTheDocument();
      expect(footer).toHaveAttribute("inert");
      // The unsaved edit stays on screen, and no later write is tried.
      expect(footer.querySelectorAll(BLOCK_BUTTONS)).toHaveLength(2);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(AUTOSAVE_DEBOUNCE_MS + 100);
      });
      expect(save).toHaveBeenCalledTimes(1);

      // Leaving through the app still asks first: the change is not on disk.
      await act(async () => {
        await router.navigate("/library/rec-1");
      });
      expect(await screen.findByText("Discard the video changes?")).toBeInTheDocument();
    }));
});

describe("VideoEditorPage — actions in the title bar (NIW2-619)", () => {
  it("renders undo, redo, capture frame, the status and Export into the title bar, not the side column", async () => {
    renderEditor();
    await waitForEditorLoaded();

    const inspector = document.querySelector('[data-testid="editor-inspector"]')!;
    const side = inspector.parentElement!;
    for (const name of ["Undo", "Redo", "Capture frame", "Export"]) {
      const button = screen.getByRole("button", { name });
      expect(headerActions.contains(button)).toBe(true);
      expect(side.contains(button)).toBe(false);
    }
    // Split and delete act on the timeline, so they live on the transport bar (NIW2-664).
    for (const name of ["Split here", "Delete segment"]) {
      expect(within(headerActions).queryByRole("button", { name })).toBeNull();
    }
    const badge = within(headerActions).getByText("ORIGINAL UNTOUCHED", { exact: false });
    // The badge is the first thing a crowded title bar hides; Export stays, last.
    expect(badge.closest("[data-collapse]")).toHaveAttribute("data-collapse", "badge");
    const buttons = within(headerActions).getAllByRole("button");
    expect(buttons[buttons.length - 1]).toHaveAccessibleName("Export");
  });

  describe("the badge and the Transcribe button", () => {
    const collapse = (): string | null =>
      within(headerActions)
        .getByText("ORIGINAL UNTOUCHED", { exact: false })
        .closest("[data-collapse]")!
        .getAttribute("data-collapse");

    it("collapses early where the engine runs, because the Transcribe button shares the bar", async () => {
      stubTranscriptionAvailability(true);
      renderEditor();
      await waitForEditorLoaded();
      await waitFor(() => expect(collapse()).toBe("badge badge-early"));
    });

    it("keeps its own breakpoint where the engine cannot run, even with a transcript on disk", async () => {
      stubTranscriptionAvailability(false);
      transcriptFile.state = "ready";
      renderEditor();
      await waitForEditorLoaded();
      await act(async () => {});
      expect(collapse()).toBe("badge");
    });
  });
});

describe("VideoEditorPage — playback is the play button and Space only (NIW2-619)", () => {
  it("Space starts playback", async () => {
    const playSpy = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    renderEditor();
    await waitForEditorLoaded();

    await waitFor(() => {
      fireEvent.keyDown(window, { key: " " });
      expect(playSpy).toHaveBeenCalled();
    });
    playSpy.mockRestore();
  });

  it("a click on the picture does not start playback, and no 'click to play' text is shown", async () => {
    const playSpy = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    renderEditor();
    await waitForEditorLoaded();

    fireEvent.click(document.querySelector("video")!);
    await act(async () => {});

    expect(playSpy).not.toHaveBeenCalled();
    expect(screen.queryByText(/click .*to play/i)).toBeNull();
    playSpy.mockRestore();
  });
});

describe("VideoEditorPage — transport bar", () => {
  it("clicking the mute button toggles aria-label to Unmute", async () => {
    renderEditor();
    await waitForEditorLoaded();

    fireEvent.click(screen.getByRole("button", { name: "Mute" }));

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Unmute" })).not.toBeNull();
    });
  });

  it("Forward skips five seconds through the playback seek, and Rewind comes back", async () => {
    renderEditor();
    await waitForEditorLoaded();

    fireEvent.click(screen.getByRole("button", { name: "Forward" }));
    await waitFor(() => expect(screen.getByText("0:05.0 / 0:30.0")).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "Rewind" }));
    await waitFor(() => expect(screen.getByText("0:00.0 / 0:30.0")).toBeInTheDocument());
  });

  it("Split here cuts the clip under the playhead in two", async () => {
    renderEditor();
    const footer = await waitForEditorLoaded();
    // One clip covers the recording: one block on the timeline.
    expect(footer.querySelectorAll(BLOCK_BUTTONS)).toHaveLength(1);

    // Step off t=0 so the cut lands inside the clip (a cut on the boundary is a no-op).
    fireEvent.click(screen.getByRole("button", { name: "Forward" }));
    await waitFor(() => expect(screen.getByText("0:05.0 / 0:30.0")).toBeInTheDocument());
    const split = screen.getByRole("button", { name: "Split here" });
    expect(split).toBeEnabled();
    fireEvent.click(split);

    await waitFor(() => expect(footer.querySelectorAll(BLOCK_BUTTONS)).toHaveLength(2));
  });

  it("Delete segment is disabled until a segment is selected, then removes it", async () => {
    renderEditor();
    const footer = await waitForEditorLoaded();
    // Two segments, so the only thing keeping Delete disabled is the missing selection
    // (with one item left it is disabled regardless).
    fireEvent.click(screen.getByRole("button", { name: "Forward" }));
    await waitFor(() => expect(screen.getByText("0:05.0 / 0:30.0")).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "Split here" }));
    await waitFor(() => expect(footer.querySelectorAll(BLOCK_BUTTONS)).toHaveLength(2));

    expect(screen.getByRole("button", { name: "Delete segment" })).toBeDisabled();

    fireEvent.click(footer.querySelectorAll(BLOCK_BUTTONS)[0]);
    const remove = await waitFor(() => {
      const button = screen.getByRole("button", { name: "Delete segment" });
      expect(button).toBeEnabled();
      return button;
    });
    fireEvent.click(remove);

    await waitFor(() => expect(footer.querySelectorAll(BLOCK_BUTTONS)).toHaveLength(1));
    expect(screen.getByRole("button", { name: "Delete segment" })).toBeDisabled();
  });
});

describe("VideoEditorPage — editable cursor entry", () => {
  it("hides the Cursor entry for a recording whose cursor is baked into the video", async () => {
    renderEditor();
    await waitForEditorLoaded();

    expect(screen.queryByRole("button", { name: "Cursor" })).toBeNull();
  });
});

describe("VideoEditorPage — Add from Library slide wiring", () => {
  beforeEach(() => {
    vi.stubGlobal("Image", FakeImage);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("inserts a new 5 s image slide at the chosen boundary (the start, with the playhead at 0)", async () => {
    seedCapture(PNG_BYTES);
    renderEditor();
    const footer = await waitForEditorLoaded();

    // Starting scene is a single clip covering the whole recording — one track block.
    expect(footer.querySelectorAll(BLOCK_BUTTONS)).toHaveLength(1);

    await makeDirty(footer);

    const blocks = footer.querySelectorAll(BLOCK_BUTTONS);
    // "At the start" is index 0 — the first block — whatever the playhead. Only a slide block
    // renders an <img> (its picture) and the ImagePlus
    // badge icon; a plain clip block with no decoded thumbnails renders neither.
    expect(blocks[0].querySelector("img")).not.toBeNull();
    expect(blocks[0].querySelector("svg")).not.toBeNull();
    expect(blocks[1].querySelector("img")).toBeNull();
    expect(blocks[1].querySelector("svg")).toBeNull();
    // The 30 s clip plus a slide of 5 s (not the 3 s the old Add to timeline gave).
    expect(screen.getByText(/\/ 0:35\.0$/)).toBeInTheDocument();
  });
});

describe("VideoEditorPage — background export vs. useBlocker", () => {
  beforeEach(() => {
    vi.stubGlobal("Image", FakeImage);
    startExport.mockClear();
    // These tests exercise export wiring, not the metadata guard — give the video a
    // decoded size so handleExport's videoWidth/videoHeight === 0 check doesn't block it.
    stubDecodedVideoSize(1280, 720);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    stubDecodedVideoSize(0, 0); // restore jsdom's undecoded default for other suites
  });

  const DISCARD_DIALOG_TITLE = "Discard the video changes?";

  it("an export of a scene with a joined recording is handed the end of the whole axis", async () => {
    const joinedScene = {
      ...initialScene(30),
      items: [{ id: "b-clip", kind: "clip" as const, sourceStart: 3600, sourceEnd: 3610 }],
      sources: [
        {
          id: "scene-b",
          assetId: "asset-b",
          title: "Second take",
          offset: 3600,
          durationSeconds: 40,
          width: 1280,
          height: 720,
        },
      ],
    };
    const loadSession = window.electronAPI.loadVideoEditSession;
    window.electronAPI.loadVideoEditSession = vi.fn(async () => ({
      sessionJson: serializeSession(joinedScene),
      assets: [],
    }));
    try {
      renderEditor();
      await waitForEditorLoaded();
      clickExportVideo();
      await waitFor(() => expect(startExport).toHaveBeenCalledOnce());
      // The opened file is 30 s long, but the joined recording ends at axis 3640: a webcam
      // slide-back near the end of it needs that end, or its return is cut to nothing.
      expect(startExport.mock.calls[0]![0]).toMatchObject({ sourceDurationSeconds: 3640 });
    } finally {
      for (const toast of getToasts()) dismissToast(toast.id);
      window.electronAPI.loadVideoEditSession = loadSession;
    }
  });

  it("an export runs in the background: the user stays in the editor, and the session is stamped as exported", async () => {
    // The global stub is a plain async function, not a spy; wrap it for this test only.
    const save = vi.spyOn(window.electronAPI, "saveVideoEditSession");
    seedCapture(PNG_BYTES);
    renderEditor();
    const footer = await waitForEditorLoaded();
    await makeDirty(footer);

    clickExportVideo();

    // The 4th argument stamps this scene as the one burned into the file. Without it the
    // library shows "not exported" on a recording the user exported a second ago.
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith(
        expect.any(String),
        expect.any(String),
        expect.any(Array),
        true,
      ),
    );
    expect(startExport).toHaveBeenCalledOnce();
    // No navigation: the "Ready to share" card takes over, and the editor stays open.
    expect(screen.queryByText("library-detail")).toBeNull();
    expect(screen.queryByText(DISCARD_DIALOG_TITLE)).toBeNull();
  });

  it("an export whose stamping save the folder refuses turns the editor read-only and keeps the pending edit pending (round 11 Z4)", async () => {
    const save = vi
      .spyOn(window.electronAPI, "saveVideoEditSession")
      .mockRejectedValue(
        new Error("vault-edit-project-unavailable vault-edit-project-cloud-only: not saved"),
      );
    try {
      seedCapture(PNG_BYTES);
      const router = renderEditor();
      const footer = await waitForEditorLoaded();
      await makeDirty(footer);
      // The export finishes inside the autosave debounce: the edit is still only on screen.
      clickExportVideo();

      expect(await screen.findByText(/recent changes could not be saved/i)).toBeInTheDocument();
      expect(footer).toHaveAttribute("inert");
      expect(save.mock.calls.some((call) => call[3] === true)).toBe(true);

      // The refused save did not clear the pending edit: leaving still asks first.
      await act(async () => {
        await router.navigate("/library/rec-1");
      });
      expect(await screen.findByText(DISCARD_DIALOG_TITLE)).toBeInTheDocument();
    } finally {
      save.mockRestore();
    }
  });

  it("does not stamp the session when the user kept editing while the export ran", async () => {
    let pending: { onSaved: (recording: LocalRecording) => void | Promise<void> } | null = null;
    startExport.mockImplementationOnce(async (args) => {
      pending = args;
    });
    const save = vi.spyOn(window.electronAPI, "saveVideoEditSession");
    save.mockClear();
    seedCapture(PNG_BYTES);
    renderEditor();
    const footer = await waitForEditorLoaded();
    await makeDirty(footer);
    clickExportVideo();
    await waitFor(() => expect(pending).not.toBeNull());

    // Another edit while the export encodes.
    await addCaptureAsSlide();
    await waitFor(() => expect(footer.querySelectorAll(BLOCK_BUTTONS)).toHaveLength(3));
    await closeAddFromLibrary();

    await act(async () => {
      await pending!.onSaved({
        id: "new-rec",
        assetId: "00000000-0000-0000-0000-000000000001",
        kind: "recording",
        title: "My recording (edited)",
        filePath: "/vault/new-rec.mp4",
        createdAt: 1,
        sizeBytes: 100,
        durationSeconds: 10,
        thumbnailUrl: null,
        derivedFromAssetId: null,
        sourceVideoAssetId: null,
        sourceTimeSeconds: null,
        contentSha256: null,
      });
    });
    expect(save).not.toHaveBeenCalledWith(
      expect.any(String),
      expect.any(String),
      expect.any(Array),
      true,
    );
  });

  it("blocks a normal (non-export) navigation while dirty", async () => {
    // The blocker only fires while an edit is pending, i.e. not yet written. Two
    // things make that depend on the runner's speed; either one lets the navigation
    // through, which is how this failed on CI:
    //  - autosave writes AUTOSAVE_DEBOUNCE_MS after the edit and clears the flag, so a
    //    write that never resolves keeps the edit pending for the whole test;
    //  - the flag is set in a passive effect that runs a moment AFTER the commit
    //    `makeDirty` waits for. Navigating in that gap finds nothing pending and goes
    //    through. The "Saving…" chip is set by the same effect, so waiting for it
    //    proves the flag is up.
    const save = vi
      .spyOn(window.electronAPI, "saveVideoEditSession")
      .mockReturnValue(new Promise(() => {}));
    try {
      seedCapture(PNG_BYTES);
      const router = renderEditor();
      const footer = await waitForEditorLoaded();
      await makeDirty(footer);
      expect(await screen.findByText("Saving…")).toBeInTheDocument();

      await act(async () => {
        await router.navigate("/library/rec-1");
      });

      expect(await screen.findByText(DISCARD_DIALOG_TITLE)).toBeInTheDocument();
      // Navigation is paused mid-flight: still on the editor, not the target route.
      expect(screen.queryByText("library-detail")).toBeNull();
      expect(startExport).not.toHaveBeenCalled();
    } finally {
      save.mockRestore();
    }
  });

  it("never blocks navigation when the editor is clean", async () => {
    const router = renderEditor();
    await waitForEditorLoaded(); // no edits made — controller.dirty stays false

    await act(async () => {
      await router.navigate("/library/rec-1");
    });

    expect(await screen.findByText("library-detail")).toBeInTheDocument();
    expect(screen.queryByText(DISCARD_DIALOG_TITLE)).toBeNull();
  });
});

describe("VideoEditorPage — handleExport metadata guard", () => {
  beforeEach(() => {
    startExport.mockClear();
    // jsdom's HTMLVideoElement.videoWidth/videoHeight default to 0 (no real decode)
    // — exactly the "still loading" condition the guard exists to catch. No stub
    // needed here; stubDecodedVideoSize(0, 0) is the implicit starting state.
  });

  afterEach(() => {
    for (const t of getToasts()) dismissToast(t.id);
  });

  it("refuses to start the export and shows a toast when videoWidth is 0 (stream not decoded yet)", async () => {
    renderEditor();
    await waitForEditorLoaded();

    // Initial scene has one clip so the export button is enabled (not disabled by
    // the empty-timeline guard) — clicking it hits the videoWidth === 0 guard instead.
    clickExportVideo();

    // Wait for the toast first, then assert the negative. A bare
    // `not.toHaveBeenCalled()` after a click passes just as happily when the
    // handler never ran at all, so it needs an observable effect to anchor it —
    // the toast proves the guard is what refused.
    await waitFor(() => {
      expect(getToasts()).toContainEqual(
        expect.objectContaining({
          message: "The video is still loading. Try again in a moment.",
        }),
      );
    });
    expect(startExport).not.toHaveBeenCalled();
  });

  it("refuses to start the export when only videoHeight is 0", async () => {
    stubDecodedVideoSize(1280, 0);
    renderEditor();
    await waitForEditorLoaded();

    clickExportVideo();

    // Same guard, same toast: waiting for it is what makes the negative below mean
    // "the guard refused" rather than "the handler had not started".
    await waitFor(() => {
      expect(getToasts()).toContainEqual(
        expect.objectContaining({
          message: "The video is still loading. Try again in a moment.",
        }),
      );
    });
    expect(startExport).not.toHaveBeenCalled();
    stubDecodedVideoSize(0, 0); // restore the undecoded default for other suites
  });

  it("starts the export once the video has a decoded size", async () => {
    stubDecodedVideoSize(1280, 720);
    renderEditor();
    await waitForEditorLoaded();

    clickExportVideo();

    await waitFor(() => {
      expect(startExport).toHaveBeenCalledOnce();
    });
    stubDecodedVideoSize(0, 0); // restore the undecoded default for other suites
  });
});

describe("VideoEditorPage — Add from Library decode failure", () => {
  class FailingImage {
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    naturalWidth = 0;
    naturalHeight = 0;
    set src(_value: string) {
      // Simulate the async decode failure a corrupt/unsupported file would trigger.
      queueMicrotask(() => this.onerror?.());
    }
  }

  beforeEach(() => {
    vi.stubGlobal("Image", FailingImage);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    for (const t of getToasts()) dismissToast(t.id);
  });

  it("shows a toast and leaves the timeline untouched when the image fails to decode", async () => {
    seedCapture(new Uint8Array([0x00, 0x01]));
    renderEditor();
    const footer = await waitForEditorLoaded();

    await addCaptureAsSlide();

    await waitFor(() => {
      expect(getToasts()).toContainEqual(
        expect.objectContaining({
          message: "Couldn't load the image. Try another file.",
        }),
      );
    });
    // No slide was inserted — still the single starting clip block.
    expect(footer.querySelectorAll(BLOCK_BUTTONS)).toHaveLength(1);
  });

  it("shows the same toast and inserts nothing when the capture's file cannot be read", async () => {
    const read = seedCapture(PNG_BYTES);
    read.mockRejectedValueOnce(new Error("gone"));
    renderEditor();
    const footer = await waitForEditorLoaded();

    await addCaptureAsSlide();

    await waitFor(() => {
      expect(getToasts()).toContainEqual(
        expect.objectContaining({ message: "Couldn't load the image. Try another file." }),
      );
    });
    expect(footer.querySelectorAll(BLOCK_BUTTONS)).toHaveLength(1);
  });
});

describe("VideoEditorPage — keydown gate behind open modals", () => {
  // The videoExport.status !== "idle" half of the same OR-gated early return is
  // covered structurally (same line, same condition shape) rather than with its own
  // dynamic test here — the mocked useVideoExport() hook returns a fixed "idle" for
  // this whole file, and forcing it to "exporting" mid-test would require reaching
  // into React internals rather than driving the UI, which use-video-export.test.ts
  // already exercises for the real hook's status transitions.
  beforeEach(() => {
    vi.stubGlobal("Image", FakeImage);
    // Dirty-edit setup below goes through the image-add flow, not export — give the
    // video a decoded size so it never trips the unrelated metadata guard.
    stubDecodedVideoSize(1280, 720);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    stubDecodedVideoSize(0, 0);
  });

  it("does not toggle playback via Space while the discard-changes modal is open (blocker.state === 'blocked')", async () => {
    const playSpy = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    seedCapture(PNG_BYTES);
    const router = renderEditor();
    const footer = await waitForEditorLoaded();
    await makeDirty(footer);

    await act(async () => {
      await router.navigate("/library/rec-1");
    });
    expect(await screen.findByText("Discard the video changes?")).toBeInTheDocument();

    fireEvent.keyDown(window, { key: " " });

    // Let any queued effect or promise the keydown could have started settle, so
    // this negative means "the gate held" and not "playback had not begun yet".
    await act(async () => {});

    expect(playSpy).not.toHaveBeenCalled();
    playSpy.mockRestore();
  });
});

describe("VideoEditorPage — shortcuts leave dropdowns alone", () => {
  it("does not toggle playback when Space is pressed in a select (e.g. the cursor style)", async () => {
    const playSpy = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    renderEditor();
    await waitForEditorLoaded();
    const select = document.createElement("select");
    document.body.appendChild(select);

    fireEvent.keyDown(select, { key: " " });
    await act(async () => {});

    expect(playSpy).not.toHaveBeenCalled();
    select.remove();
    playSpy.mockRestore();
  });
});

describe("VideoEditorPage — a selected zoom keeps the live zoomed preview", () => {
  async function selectNewZoom(): Promise<void> {
    renderEditor();
    await waitForEditorLoaded();
    fireEvent.click(screen.getByRole("button", { name: "Zoom" }));
    await screen.findByRole("heading", { name: "Zoom 1" });
  }

  it("does not swap the stage for the camera box on selection", async () => {
    await selectNewZoom();
    expect(screen.queryByTestId("camera-box")).toBeNull();
  });

  it("Adjust framing brings the camera box out and a second press puts it away", async () => {
    await selectNewZoom();
    const adjust = screen.getByRole("button", { name: "Adjust framing" });
    fireEvent.click(adjust);
    expect(screen.getByTestId("camera-box")).toBeInTheDocument();
    fireEvent.click(adjust);
    expect(screen.queryByTestId("camera-box")).toBeNull();
  });

  it("removing the selected zoom closes the framing box, and a new zoom starts without it", async () => {
    await selectNewZoom();
    fireEvent.click(screen.getByRole("button", { name: "Adjust framing" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove this zoom" }));
    await waitFor(() => expect(screen.queryByTestId("camera-box")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Zoom" }));
    await screen.findByRole("heading", { name: "Zoom 1" });
    expect(screen.queryByTestId("camera-box")).toBeNull();
  });

  it("picking an annotation tool deselects the zoom", async () => {
    await selectNewZoom();
    fireEvent.click(screen.getByRole("button", { name: "Box" }));
    await waitFor(() => expect(screen.queryByRole("heading", { name: "Zoom 1" })).toBeNull());
  });

  it("selecting a zoom while an annotation tool is armed returns to the select tool", async () => {
    await selectNewZoom();
    fireEvent.click(screen.getByRole("button", { name: "Box" }));
    await waitFor(() => expect(screen.queryByRole("heading", { name: "Zoom 1" })).toBeNull());
    expect(screen.getByRole("button", { name: "Box" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: "Zoom" }));
    await screen.findByRole("heading", { name: "Zoom 1" });
    expect(screen.getByRole("button", { name: "Box" })).toHaveAttribute("aria-pressed", "false");
  });
});

describe("VideoEditorPage — Delete works while an inspector slider holds focus", () => {
  // Selecting a zoom moves focus into the inspector (focusInspectorFirstControl), whose
  // first control is the Level range input. A range input edits no text, so Delete and
  // Backspace must still remove the selected zoom from there.
  it("Backspace on the focused Level slider removes the selected zoom", async () => {
    renderEditor();
    const footer = await waitForEditorLoaded();
    fireEvent.click(screen.getByRole("button", { name: "Zoom" }));
    await screen.findByRole("heading", { name: "Zoom 1" });
    expect(footer.querySelector("[data-zoom-id]")).not.toBeNull();

    const level = screen.getByRole("slider", { name: "Level" });
    level.focus();
    expect(document.activeElement).toBe(level);

    fireEvent.keyDown(level, { key: "Backspace" });
    await waitFor(() => {
      expect(footer.querySelector("[data-zoom-id]")).toBeNull();
    });
  });
});

describe("VideoEditorPage — Delete removes a selected mute", () => {
  it("Mute here adds a selected range; Delete removes it", async () => {
    renderEditor();
    const footer = await waitForEditorLoaded();
    fireEvent.click(screen.getByRole("button", { name: "Audio" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Mute a section" }));
    const block = await waitFor(() => {
      const found = footer.querySelector("[data-mute-id]");
      expect(found).not.toBeNull();
      return found as HTMLElement;
    });
    expect(block).toHaveAttribute("aria-pressed", "true");
    fireEvent.keyDown(window, { key: "Delete" });
    await waitFor(() => {
      expect(footer.querySelector("[data-mute-id]")).toBeNull();
    });
  });
});

describe("VideoEditorPage — Space on a focused checkbox stays with the checkbox", () => {
  it("does not toggle playback and lets the checkbox toggle itself", async () => {
    const playSpy = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    try {
      renderEditor();
      await waitForEditorLoaded();
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      document.body.appendChild(checkbox);
      checkbox.focus();
      const event = fireEvent.keyDown(checkbox, { key: " " });
      await act(async () => {});
      expect(event).toBe(true); // not prevented: the browser toggles the checkbox
      expect(playSpy).not.toHaveBeenCalled();
      checkbox.remove();
    } finally {
      playSpy.mockRestore();
    }
  });
});

describe("VideoEditorPage — a tool flyout keeps its keys to itself", () => {
  beforeEach(() => {
    stubDecodedVideoSize(1280, 720);
  });

  afterEach(() => {
    stubDecodedVideoSize(0, 0);
  });

  async function openAudioFlyoutWithZoomSelected(): Promise<HTMLElement> {
    renderEditor();
    await waitForEditorLoaded();
    fireEvent.click(screen.getByRole("button", { name: "Zoom" }));
    await screen.findByRole("heading", { name: "Zoom 1" });
    fireEvent.click(screen.getByRole("button", { name: "Audio" }));
    return screen.getByRole("menu", { name: "Audio" });
  }

  it("Escape closes the flyout and leaves the selected zoom selected", async () => {
    const menu = await openAudioFlyoutWithZoomSelected();
    fireEvent.keyDown(menu, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(screen.getByRole("heading", { name: "Zoom 1" })).toBeInTheDocument();
  });

  it("Space picks the focused option and does not toggle playback", async () => {
    const playSpy = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    try {
      await openAudioFlyoutWithZoomSelected();
      playSpy.mockClear();
      fireEvent.keyDown(document.activeElement!, { key: " " });
      expect(screen.queryByRole("menu")).toBeNull();
      expect(playSpy).not.toHaveBeenCalled();
    } finally {
      playSpy.mockRestore();
    }
  });

  it("a shortcut letter typed in the flyout does not arm a tool underneath", async () => {
    const menu = await openAudioFlyoutWithZoomSelected();
    fireEvent.keyDown(menu, { key: "r" });
    expect(screen.getByRole("button", { name: "Box" }).className).not.toMatch(/toolActive/);
  });
});

describe("toolForShortcut — the keyboard agrees with the toolbar's disabled states", () => {
  it("maps each annotation shortcut to its tool", () => {
    expect(toolForShortcut("v", { onSlide: false })).toBe("select");
    expect(toolForShortcut("r", { onSlide: false })).toBe("box");
    expect(toolForShortcut("a", { onSlide: false })).toBe("arrow");
    expect(toolForShortcut("t", { onSlide: false })).toBe("text");
  });

  it("maps B and C to the privacy tools off a slide", () => {
    expect(toolForShortcut("b", { onSlide: false })).toBe("blur");
    expect(toolForShortcut("c", { onSlide: false })).toBe("cover");
  });

  it("refuses B and C on a slide — the toolbar disables those buttons there", () => {
    expect(toolForShortcut("b", { onSlide: true })).toBeNull();
    expect(toolForShortcut("c", { onSlide: true })).toBeNull();
  });

  it("leaves the annotation tools alone on a slide — only privacy is gated", () => {
    expect(toolForShortcut("v", { onSlide: true })).toBe("select");
    expect(toolForShortcut("r", { onSlide: true })).toBe("box");
    expect(toolForShortcut("t", { onSlide: true })).toBe("text");
  });

  it("returns null for a key that is not a shortcut", () => {
    expect(toolForShortcut("q", { onSlide: false })).toBeNull();
    expect(toolForShortcut("enter", { onSlide: false })).toBeNull();
    // `key in obj` walks the prototype chain; a real KeyboardEvent never produces
    // these, but the lookup must not resolve them to a "tool" either.
    expect(toolForShortcut("constructor", { onSlide: false })).toBeNull();
  });
});

describe("VideoEditorPage — tool shortcuts end to end", () => {
  beforeEach(() => {
    vi.stubGlobal("Image", FakeImage);
    stubDecodedVideoSize(1280, 720);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    stubDecodedVideoSize(0, 0);
  });

  it("R arms the Box tool from the keyboard", async () => {
    renderEditor();
    await waitForEditorLoaded();

    // The class lands on a re-render, not on the event. Asserting it synchronously
    // reads the DOM one render too early and only passes when the machine is fast
    // enough — which is how this failed under a parallel `turbo run test`.
    await pressUntil("r", () => {
      expect(screen.getByRole("button", { name: "Box" }).className).toMatch(/toolActive/);
    });
  });

  it.each([
    ["a", "Arrow", "annotate"],
    ["t", "Text", "annotate"],
    ["b", "Blur", "privacy"],
    ["c", "Cover", "privacy"],
  ])("%s goes straight to %s, shown on the %s button", async (key, name, group) => {
    renderEditor();
    await waitForEditorLoaded();

    await pressUntil(key, () => {
      const button = screen.getByRole("button", { name });
      expect(button).toHaveAttribute("data-tool-group", group);
      expect(button.className).toMatch(/toolActive/);
    });
  });

  it("Shift+R cycles Annotate to its next variant; Shift+B on Select arms the next after Blur", async () => {
    renderEditor();
    await waitForEditorLoaded();

    await pressUntil("r", () => {
      expect(screen.getByRole("button", { name: "Box" }).className).toMatch(/toolActive/);
    });
    fireEvent.keyDown(window, { key: "R", shiftKey: true });
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Arrow" }).className).toMatch(/toolActive/);
    });
    fireEvent.keyDown(window, { key: "R", shiftKey: true });
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Text" }).className).toMatch(/toolActive/);
    });

    // From another group's tool, Shift+B starts from Blur and lands on Cover.
    fireEvent.keyDown(window, { key: "B", shiftKey: true });
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Cover" }).className).toMatch(/toolActive/);
    });
  });

  it("V hands the tool back to select after R armed Box", async () => {
    renderEditor();
    await waitForEditorLoaded();

    await pressUntil("r", () => {
      expect(screen.getByRole("button", { name: "Box" }).className).toMatch(/toolActive/);
    });

    fireEvent.keyDown(window, { key: "v" });

    // The way back was untested: `toolForShortcut` proves "v" maps to select as a
    // pure function, but nothing proved the page acts on it and disarms Box.
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Box" }).className).not.toMatch(/toolActive/);
    });
    expect(screen.getByRole("button", { name: "Select" }).className).toMatch(/toolActive/);
  });
});

// The floating `OverlayOptions` popover (`.optionsFloat`) is gone — annotation controls
// now live in the inspector column alongside ZoomInspector / BlurInspector /
// CoverInspector (backlog/video-editor-annotation-inspector). These tests cover what the
// page harness can honestly reach; see the comment before the last test for what is
// deliberately NOT covered here (and why).
describe("VideoEditorPage — inspector column priority (annotation follow-ups)", () => {
  beforeEach(() => {
    vi.stubGlobal("Image", FakeImage);
    stubDecodedVideoSize(1280, 720);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    stubDecodedVideoSize(0, 0);
  });

  it("shows the Detection panel by default (select tool, nothing selected)", async () => {
    renderEditor();
    await waitForEditorLoaded();

    // The footer this harness waits on and the inspector column land on different
    // renders, so the inspector's heading is a `findBy`, not a `getBy`.
    expect(await screen.findByRole("heading", { name: "Detection" })).toBeInTheDocument();
  });

  it("arming the Box tool (R) shows the annotation defaults panel in the inspector, with no floating popover duplicating its controls", async () => {
    renderEditor();
    await waitForEditorLoaded();

    await pressUntil("r", () => {
      expect(screen.getByRole("heading", { name: "Next annotation" })).toBeInTheDocument();
    });
    // Before this change, the same "Color" picker rendered twice: once in the floating
    // OverlayOptions popover over the stage, once (if it existed) in the inspector. Now
    // there is exactly one, and it lives inside the inspector column.
    const colorLabels = screen.getAllByText("Color");
    expect(colorLabels).toHaveLength(1);
    const inspector = document.querySelector('[data-testid="editor-inspector"]')!;
    expect(inspector.contains(colorLabels[0])).toBe(true);
  });

  // The seek-on-zoom-select rule (seekTargetForSegment: seek only when the playhead is
  // outside the segment) is a pure function covered on its own in select-seek.test.ts.
  // Driving a REAL zoom segment through this page's harness would require a cursor-track
  // fixture wired through withInitialZooms/useZoomEditing, which this file's harness
  // does not set up (no test here creates a cursor track) — faking that path would test
  // a shape the real detector never produces, so it is intentionally left uncovered at
  // the page level. Likewise, the post-selection focus move (focusInspectorFirstControl,
  // scheduled via requestAnimationFrame) has its own unit tests in
  // focus-inspector.test.ts; asserting the rAF callback fired from inside this page's
  // jsdom harness would be timing-fragile without an existing fake-timers/rAF-flush
  // pattern already in this file, so it is skipped here too.
});

// The webcam layer (features/webcam): everything it adds hangs off the sidecar's webcam track.
// The loader (review W6): a saved session meets the sidecar, which alone decides whether the
// recording has a webcam (`reconcileWebcam`).
describe("VideoEditorPage — loading a session against the webcam sidecar", () => {
  const WITH_WEBCAM: VideoEditorSource = {
    ...SOURCE,
    webcam: { startOffsetMs: 0, offsetQuality: "exact", width: 1280, height: 720, fps: 30 },
  };
  const original = window.electronAPI.loadVideoEditSession;
  const savedSession = (sessionJson: string): void => {
    window.electronAPI.loadVideoEditSession = vi.fn(async () => ({ sessionJson, assets: [] }));
  };
  afterEach(() => {
    window.electronAPI.loadVideoEditSession = original;
  });

  it("a session saved before the webcam keeps its edits and gets the layer seeded from the sidecar", async () => {
    savedSession(SESSION_BEFORE_WEBCAM);
    renderEditor(WITH_WEBCAM);
    const footer = await waitForEditorLoaded();
    expect(getToasts().map((toast) => toast.message)).toContain("Restored your previous edit");
    expect(footer.querySelector('[data-zoom-id="zoom-1"]')).not.toBeNull();
    expect(footer.querySelector('[data-testid="webcam-lane"]')).not.toBeNull();
    expect(footer.querySelectorAll("[data-webcam-id]")).toHaveLength(0);
    expect(screen.getByTestId("webcam-layer")).toBeInTheDocument();
  });

  it("the same session on a recording without a webcam opens exactly as before", async () => {
    savedSession(SESSION_BEFORE_WEBCAM);
    renderEditor();
    const footer = await waitForEditorLoaded();
    expect(footer.querySelector('[data-zoom-id="zoom-1"]')).not.toBeNull();
    expect(footer.querySelector('[data-testid="webcam-lane"]')).toBeNull();
    expect(screen.queryByTestId("webcam-layer")).toBeNull();
  });

  it("a saved layer is restored with its segments; the sidecar's absence drops it", async () => {
    const scene = JSON.parse(SESSION_BEFORE_WEBCAM).scene;
    const withLayer = JSON.stringify({
      version: 1,
      scene: {
        ...scene,
        webcam: {
          layout: { ...WEBCAM_DEFAULTS },
          segments: [{ id: "cam-hidden", start: 3, end: 6, mode: "hidden" }],
        },
      },
    });
    savedSession(withLayer);
    renderEditor(WITH_WEBCAM);
    let footer = await waitForEditorLoaded();
    expect(footer.querySelector('[data-webcam-id="cam-hidden"]')).not.toBeNull();
    cleanup();

    savedSession(withLayer);
    renderEditor();
    footer = await waitForEditorLoaded();
    expect(footer.querySelector('[data-testid="webcam-lane"]')).toBeNull();
    expect(screen.queryByTestId("webcam-layer")).toBeNull();
  });
});

describe("VideoEditorPage — webcam track", () => {
  const WITH_WEBCAM: VideoEditorSource = {
    ...SOURCE,
    webcam: { startOffsetMs: 120, offsetQuality: "exact", width: 1280, height: 720, fps: 30 },
  };

  it("a recording without a webcam shows no lane, no layer, no second video and no hide action", async () => {
    thumbnailCalls.length = 0;
    renderEditor();
    const footer = await waitForEditorLoaded();
    expect(footer.querySelector('[data-testid="webcam-lane"]')).toBeNull();
    expect(screen.queryByTestId("webcam-layer")).toBeNull();
    expect(document.querySelectorAll("video")).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Hide camera from here" })).toBeNull();
    // No webcam file to decode: the webcam filmstrip is asked for nothing.
    expect(thumbnailCalls.some((args) => String(args[0]).startsWith("kaipu-media://webcam"))).toBe(
      false,
    );
  });

  it("the webcam lane's filmstrip decodes the webcam file at its offset", async () => {
    thumbnailCalls.length = 0;
    renderEditor(WITH_WEBCAM);
    await waitForEditorLoaded();
    expect(thumbnailCalls).toContainEqual([
      "kaipu-media://webcam/rec-1",
      SOURCE.durationSeconds,
      0.12,
    ]);
  });

  it("a recording with a webcam gets the lane, the layer's own muted video and the hide action", async () => {
    renderEditor(WITH_WEBCAM);
    const footer = await waitForEditorLoaded();
    expect(footer.querySelector('[data-testid="webcam-lane"]')).not.toBeNull();
    expect(screen.getByText("Webcam")).toBeInTheDocument();
    const cam = screen.getByTestId("webcam-video") as HTMLVideoElement;
    expect(cam.getAttribute("src")).toBe("kaipu-media://webcam/rec-1");
    expect(cam.muted).toBe(true);
    expect(screen.getByRole("button", { name: "Hide camera from here" })).toBeInTheDocument();
  });

  it("Hide camera from here adds a selected hidden section; Delete removes it", async () => {
    renderEditor(WITH_WEBCAM);
    const footer = await waitForEditorLoaded();
    fireEvent.click(screen.getByRole("button", { name: "Hide camera from here" }));
    const block = await waitFor(() => {
      const found = footer.querySelector('[data-webcam-id][data-mode="hidden"]');
      expect(found).not.toBeNull();
      return found as HTMLElement;
    });
    expect(block).toHaveAttribute("aria-pressed", "true");
    expect(await screen.findByRole("heading", { name: "Camera hidden" })).toBeInTheDocument();
    await waitFor(() => {
      fireEvent.keyDown(window, { key: "Delete" });
      expect(footer.querySelector("[data-webcam-id]")).toBeNull();
    });
  });

  it("draws the bubble once both files report their size, and hides it while holding the original", async () => {
    stubDecodedVideoSize(1280, 720);
    try {
      renderEditor(WITH_WEBCAM);
      await waitForEditorLoaded();
      const main = Array.from(document.querySelectorAll("video")).find(
        (v) => v.dataset.testid !== "webcam-video",
      )!;
      fireEvent.loadedMetadata(main);
      const cam = screen.getByTestId("webcam-video") as HTMLVideoElement;
      Object.defineProperty(cam, "duration", { configurable: true, get: () => 60 });
      fireEvent.loadedMetadata(cam);
      // Main video at 0 s; the webcam has not decoded a frame yet, so nothing shows.
      expect(screen.getByTestId("webcam-layer").style.display).toBe("none");
      // The webcam decodes its first frame; the bubble may now show.
      Object.defineProperty(cam, "readyState", { configurable: true, get: () => 2 });
      fireEvent.loadedData(cam);
      main.currentTime = 1;
      fireEvent(main, new Event("seeked"));
      expect(screen.getByTestId("webcam-layer").style.display).toBe("");
      const hold = screen.getByRole("button", { name: /original/i, pressed: false });
      fireEvent.pointerDown(hold, { pointerId: 1 });
      await waitFor(() => expect(screen.getByTestId("webcam-layer").style.display).toBe("none"));
      fireEvent.pointerUp(hold, { pointerId: 1 });
      await waitFor(() => expect(screen.getByTestId("webcam-layer").style.display).toBe(""));
    } finally {
      stubDecodedVideoSize(0, 0);
    }
  });

  // Review S1: a slider drag must outlive the playhead entering an override. The Camera panel
  // keeps its Whole video tab when that happens (the tab edits the whole video's look, never
  // the part under the playhead), so the slider stays mounted and the scene's drag closes.
  it("a slider drag survives the playhead entering a part; commits and undo still land", async () => {
    const scene = JSON.parse(SESSION_BEFORE_WEBCAM).scene;
    const original = window.electronAPI.loadVideoEditSession;
    window.electronAPI.loadVideoEditSession = vi.fn(async () => ({
      sessionJson: JSON.stringify({
        version: 1,
        scene: {
          ...scene,
          webcam: {
            layout: { ...WEBCAM_DEFAULTS, scaleDuringZoom: 0.7 },
            segments: [{ id: "cam-ov", start: 5, end: 8, mode: "override", layout: {} }],
          },
        },
      }),
      assets: [],
    }));
    try {
      renderEditor(WITH_WEBCAM);
      await waitForEditorLoaded();
      const bubble = screen.getByTestId("webcam-layer");
      fireEvent.pointerDown(bubble, { pointerId: 1 });
      fireEvent.pointerUp(bubble, { pointerId: 1 });
      expect(await screen.findByRole("heading", { name: "Camera" })).toBeInTheDocument();
      fireEvent.click(screen.getByRole("tab", { name: "Whole video" }));

      const shrink = screen.getByRole("slider", { name: "Size during zoom" });
      fireEvent.pointerDown(shrink, { pointerId: 2 });
      fireEvent.change(shrink, { target: { value: "0.5" } });
      const main = Array.from(document.querySelectorAll("video")).find(
        (v) => v.dataset.testid !== "webcam-video",
      )!;
      main.currentTime = 6;
      fireEvent.timeUpdate(main);
      expect(screen.getByRole("slider", { name: "Size during zoom" })).toBe(shrink);
      fireEvent.pointerUp(shrink, { pointerId: 2 });

      // Drag over: a commit lands on the whole video's look, and one undo takes it back.
      fireEvent.click(screen.getByRole("button", { name: "Square" }));
      expect(screen.getByRole("button", { name: "Square" })).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      fireEvent.keyDown(window, { key: "z", ctrlKey: true });
      await waitFor(() =>
        expect(screen.getByRole("button", { name: "Square" })).toHaveAttribute(
          "aria-pressed",
          "false",
        ),
      );
    } finally {
      window.electronAPI.loadVideoEditSession = original;
    }
  });

  // A part (source 5 to 8, sliding in) and a hidden range (source 14 to 18) on the webcam layer.
  async function openWithCameraBlocks(): Promise<{ footer: HTMLElement; main: HTMLVideoElement }> {
    const scene = JSON.parse(SESSION_BEFORE_WEBCAM).scene;
    window.electronAPI.loadVideoEditSession = vi.fn(async () => ({
      sessionJson: JSON.stringify({
        version: 1,
        scene: {
          ...scene,
          webcam: {
            layout: { ...WEBCAM_DEFAULTS },
            segments: [
              {
                id: "cam-ov",
                start: 5,
                end: 8,
                mode: "override",
                layout: { position: { x: 0.88, y: 0.18 } },
                transition: { kind: "slide", ms: 700, easing: "ease-in-out" },
              },
              { id: "cam-h", start: 14, end: 18, mode: "hidden" },
            ],
          },
        },
      }),
      assets: [],
    }));
    renderEditor(WITH_WEBCAM);
    const footer = await waitForEditorLoaded();
    const main = Array.from(document.querySelectorAll("video")).find(
      (v) => v.dataset.testid !== "webcam-video",
    )!;
    return { footer, main };
  }
  const moveTo = (main: HTMLVideoElement, seconds: number): void => {
    main.currentTime = seconds;
    fireEvent.timeUpdate(main);
  };

  it("the rail's Hide camera from here is disabled inside a part, inside a hidden range and with under a second of room, and says why", async () => {
    const original = window.electronAPI.loadVideoEditSession;
    try {
      const { main } = await openWithCameraBlocks();
      const hide = (): HTMLElement => screen.getByRole("button", { name: "Hide camera from here" });
      // Source 0: outside every block, with room.
      expect(hide()).toBeEnabled();
      moveTo(main, 6);
      await waitFor(() => expect(hide()).toBeDisabled());
      expect(hide().title).toMatch(/Inside a part the camera cannot be hidden/);
      moveTo(main, 15);
      await waitFor(() => expect(hide().title).toMatch(/already hidden here/));
      expect(hide()).toBeDisabled();
      moveTo(main, 13.5);
      await waitFor(() => expect(hide().title).toMatch(/under 1 second is left/));
      expect(hide()).toBeDisabled();
      moveTo(main, 1);
      await waitFor(() => expect(hide()).toBeEnabled());
    } finally {
      window.electronAPI.loadVideoEditSession = original;
    }
  });

  it("Play the slide goes half a second before the part and plays from there", async () => {
    const original = window.electronAPI.loadVideoEditSession;
    const playSpy = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    try {
      const { footer, main } = await openWithCameraBlocks();
      fireEvent.click(footer.querySelector('[data-webcam-id="cam-ov"]')!);
      const play = await screen.findByRole("button", { name: "Play the slide" });
      playSpy.mockClear();
      fireEvent.click(play);
      // Source 5 - 0.5 s: the slide starts from where the camera was.
      await waitFor(() => expect(main.currentTime).toBeCloseTo(4.5, 1));
      await waitFor(() => expect(playSpy).toHaveBeenCalled());
    } finally {
      playSpy.mockRestore();
      window.electronAPI.loadVideoEditSession = original;
    }
  });

  it("grabbing the bubble opens the Camera panel, with no Position grid", async () => {
    renderEditor(WITH_WEBCAM);
    await waitForEditorLoaded();
    fireEvent.pointerDown(screen.getByTestId("webcam-layer"), { pointerId: 1 });
    expect(await screen.findByRole("heading", { name: "Camera" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "This part" })).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Position" })).toBeNull();
  });
});

// Camera parts, drag-first: dropping the bubble outside every part asks before the scene changes.
describe("VideoEditorPage — dropping the camera bubble", () => {
  const WITH_WEBCAM: VideoEditorSource = {
    ...SOURCE,
    webcam: { startOffsetMs: 0, offsetQuality: "exact", width: 1280, height: 720, fps: 30 },
  };

  /**
   * The editor with the bubble drawn at 1 s, then the bubble dragged 100 px to the right.
   * `selectFirst`: a click on the bubble first, which selects it (a pointer-down alone does not).
   */
  async function dropBubble({ selectFirst = false } = {}): Promise<HTMLElement> {
    renderEditor(WITH_WEBCAM);
    const footer = await waitForEditorLoaded();
    const main = Array.from(document.querySelectorAll("video")).find(
      (v) => v.dataset.testid !== "webcam-video",
    )!;
    fireEvent.loadedMetadata(main);
    const cam = screen.getByTestId("webcam-video") as HTMLVideoElement;
    Object.defineProperty(cam, "duration", { configurable: true, get: () => 60 });
    Object.defineProperty(cam, "readyState", { configurable: true, get: () => 2 });
    fireEvent.loadedMetadata(cam);
    fireEvent.loadedData(cam);
    main.currentTime = 1;
    fireEvent(main, new Event("seeked"));
    screen.getByTestId("webcam-slot").getBoundingClientRect = () =>
      ({ width: 1000, height: 1000 }) as DOMRect;
    const bubble = screen.getByTestId("webcam-layer");
    if (selectFirst) {
      fireEvent.pointerDown(bubble, { clientX: 500, clientY: 500, pointerId: 1 });
      fireEvent.pointerUp(bubble, { clientX: 500, clientY: 500, pointerId: 1 });
    }
    fireEvent.pointerDown(bubble, { clientX: 500, clientY: 500, pointerId: 1 });
    fireEvent.pointerMove(bubble, { clientX: 300, clientY: 500, pointerId: 1 });
    fireEvent.pointerUp(bubble, { clientX: 300, clientY: 500, pointerId: 1 });
    return footer;
  }

  it("asks where the camera belongs and leaves the lane empty until it is answered", async () => {
    stubDecodedVideoSize(1280, 720);
    try {
      const footer = await dropBubble();
      expect(await screen.findByRole("group", { name: "Where to keep the camera" })).toBeVisible();
      expect(footer.querySelector("[data-webcam-id]")).toBeNull();
      // The lane previews where the part would go.
      expect(footer.querySelector("[data-webcam-pending]")).not.toBeNull();
    } finally {
      stubDecodedVideoSize(0, 0);
    }
  });

  it("'Only for this part' puts a selected part on the lane and closes the card", async () => {
    stubDecodedVideoSize(1280, 720);
    try {
      const footer = await dropBubble();
      fireEvent.click(await screen.findByRole("button", { name: /Only for this part/ }));
      await waitFor(() => {
        const part = footer.querySelector('[data-webcam-id][data-mode="override"]');
        expect(part).not.toBeNull();
        expect(part).toHaveAttribute("aria-pressed", "true");
      });
      expect(screen.queryByRole("group", { name: "Where to keep the camera" })).toBeNull();
      expect(footer.querySelector("[data-webcam-pending]")).toBeNull();
    } finally {
      stubDecodedVideoSize(0, 0);
    }
  });

  it("picking the bubble up while the video plays pauses it", async () => {
    stubDecodedVideoSize(1280, 720);
    const playSpy = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    try {
      renderEditor(WITH_WEBCAM);
      await waitForEditorLoaded();
      const main = Array.from(document.querySelectorAll("video")).find(
        (v) => v.dataset.testid !== "webcam-video",
      )!;
      fireEvent.loadedMetadata(main);
      const cam = screen.getByTestId("webcam-video") as HTMLVideoElement;
      Object.defineProperty(cam, "duration", { configurable: true, get: () => 60 });
      Object.defineProperty(cam, "readyState", { configurable: true, get: () => 2 });
      fireEvent.loadedMetadata(cam);
      fireEvent.loadedData(cam);
      fireEvent.keyDown(window, { key: " " });
      expect(await screen.findByRole("button", { name: "Pause" })).toBeInTheDocument();
      screen.getByTestId("webcam-slot").getBoundingClientRect = () =>
        ({ width: 1000, height: 1000 }) as DOMRect;
      const bubble = screen.getByTestId("webcam-layer");
      fireEvent.pointerDown(bubble, { clientX: 500, clientY: 500, pointerId: 1 });
      fireEvent.pointerMove(bubble, { clientX: 300, clientY: 500, pointerId: 1 });
      expect(await screen.findByRole("button", { name: "Play" })).toBeInTheDocument();
    } finally {
      playSpy.mockRestore();
      stubDecodedVideoSize(0, 0);
    }
  });

  /**
   * Plays, drags the bubble out of every part and drops it. `stoppedAt` is where the
   * video reports it stopped; a time update then arrives, as the one the pause queues does.
   */
  async function playThenDrop(
    stoppedAt: number,
  ): Promise<{ footer: HTMLElement; main: HTMLVideoElement }> {
    renderEditor(WITH_WEBCAM);
    const footer = await waitForEditorLoaded();
    const main = Array.from(document.querySelectorAll("video")).find(
      (v) => v.dataset.testid !== "webcam-video",
    )! as HTMLVideoElement;
    fireEvent.loadedMetadata(main);
    const cam = screen.getByTestId("webcam-video") as HTMLVideoElement;
    Object.defineProperty(cam, "duration", { configurable: true, get: () => 60 });
    Object.defineProperty(cam, "readyState", { configurable: true, get: () => 2 });
    fireEvent.loadedMetadata(cam);
    fireEvent.loadedData(cam);
    fireEvent.keyDown(window, { key: " " });
    expect(await screen.findByRole("button", { name: "Pause" })).toBeInTheDocument();
    main.currentTime = 1;
    fireEvent.timeUpdate(main);
    screen.getByTestId("webcam-slot").getBoundingClientRect = () =>
      ({ width: 1000, height: 1000 }) as DOMRect;
    const bubble = screen.getByTestId("webcam-layer");
    fireEvent.pointerDown(bubble, { clientX: 500, clientY: 500, pointerId: 1 });
    fireEvent.pointerMove(bubble, { clientX: 300, clientY: 500, pointerId: 1 });
    expect(await screen.findByRole("button", { name: "Play" })).toBeInTheDocument();
    fireEvent.pointerUp(bubble, { clientX: 300, clientY: 500, pointerId: 1 });
    main.currentTime = stoppedAt;
    fireEvent.timeUpdate(main);
    return { footer, main };
  }

  it("dropping outside a part after a drag during playback keeps the card open one time update later", async () => {
    stubDecodedVideoSize(1280, 720);
    const playSpy = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    try {
      const { footer } = await playThenDrop(1.03);
      expect(await screen.findByRole("group", { name: "Where to keep the camera" })).toBeVisible();
      expect(screen.getByRole("button", { name: "Play" })).toBeInTheDocument();
      // Answering the card still makes the part; where it starts is checked by the verify scenario.
      fireEvent.click(screen.getByRole("button", { name: /Only for this part/ }));
      await waitFor(() =>
        expect(footer.querySelector('[data-webcam-id][data-mode="override"]')).not.toBeNull(),
      );
    } finally {
      playSpy.mockRestore();
      stubDecodedVideoSize(0, 0);
    }
  });

  it("a seek after the drop closes the card, as before", async () => {
    stubDecodedVideoSize(1280, 720);
    const playSpy = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    try {
      const { main } = await playThenDrop(1);
      await screen.findByRole("group", { name: "Where to keep the camera" });
      main.currentTime = 5;
      fireEvent.timeUpdate(main);
      await waitFor(() =>
        expect(screen.queryByRole("group", { name: "Where to keep the camera" })).toBeNull(),
      );
    } finally {
      playSpy.mockRestore();
      stubDecodedVideoSize(0, 0);
    }
  });

  it("pressing play with the card open closes it, as before", async () => {
    stubDecodedVideoSize(1280, 720);
    const playSpy = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    try {
      await playThenDrop(1);
      await screen.findByRole("group", { name: "Where to keep the camera" });
      fireEvent.keyDown(window, { key: " " });
      await waitFor(() =>
        expect(screen.queryByRole("group", { name: "Where to keep the camera" })).toBeNull(),
      );
    } finally {
      playSpy.mockRestore();
      stubDecodedVideoSize(0, 0);
    }
  });

  it("Escape closes the card and the lane stays empty", async () => {
    stubDecodedVideoSize(1280, 720);
    try {
      // Selected by a click first, so the Camera panel is open when the drop asks.
      const footer = await dropBubble({ selectFirst: true });
      await screen.findByRole("group", { name: "Where to keep the camera" });
      expect(screen.getByRole("heading", { name: "Camera" })).toBeInTheDocument();
      fireEvent.keyDown(window, { key: "Escape" });
      await waitFor(() =>
        expect(screen.queryByRole("group", { name: "Where to keep the camera" })).toBeNull(),
      );
      expect(footer.querySelector("[data-webcam-id]")).toBeNull();
      // The page's own Escape clears the selection. The card's Escape must not, so the bubble
      // stays selected and the Camera panel stays open.
      expect(screen.getByRole("heading", { name: "Camera" })).toBeInTheDocument();
    } finally {
      stubDecodedVideoSize(0, 0);
    }
  });

  it("Space on a drop card choice does not toggle playback and the card stays open", async () => {
    stubDecodedVideoSize(1280, 720);
    const playSpy = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    try {
      await dropBubble({ selectFirst: true });
      const card = await screen.findByRole("group", { name: "Where to keep the camera" });
      const part = within(card).getByRole("button", { name: /Only for this part/ });
      part.focus();
      playSpy.mockClear();
      const notPrevented = fireEvent.keyDown(part, { key: " " });
      await act(async () => {});
      // The page's Space shortcut would start playback, and the card would close with it.
      expect(playSpy).not.toHaveBeenCalled();
      expect(screen.getByRole("group", { name: "Where to keep the camera" })).toBeInTheDocument();
      // Not cancelled: the browser still turns Space on a button into the click that applies it.
      expect(notPrevented).toBe(true);
    } finally {
      playSpy.mockRestore();
      stubDecodedVideoSize(0, 0);
    }
  });
});

describe("VideoEditorPage — Tracks popover (NIW2-665)", () => {
  type Settings = Awaited<ReturnType<typeof window.electronAPI.getSettings>>;
  type Patch = Parameters<typeof window.electronAPI.updateSettings>[0];
  let writes: Patch[];
  let original: Pick<
    typeof window.electronAPI,
    "getSettings" | "updateSettings" | "onSettingsChanged"
  >;

  /** A settings store that remembers what the page writes and tells its subscribers. */
  function fakeSettings(hiddenTracks: string[]): void {
    // A new window: its settings store asks the fake main again.
    resetSettingsStoreForTests();
    const base = original.getSettings();
    const listeners = new Set<(s: Settings) => void>();
    let current: Settings | null = null;
    const read = async (): Promise<Settings> => {
      current ??= { ...(await base), editor: { hiddenTracks } } as unknown as Settings;
      return current;
    };
    window.electronAPI.getSettings = read;
    window.electronAPI.updateSettings = async (patch: Patch) => {
      writes.push(patch);
      current = { ...(await read()), ...patch } as Settings;
      listeners.forEach((listener) => listener(current!));
      return current;
    };
    window.electronAPI.onSettingsChanged = (cb) => {
      listeners.add(cb as (s: Settings) => void);
      return () => listeners.delete(cb as (s: Settings) => void);
    };
  }

  beforeEach(() => {
    writes = [];
    original = {
      getSettings: window.electronAPI.getSettings,
      updateSettings: window.electronAPI.updateSettings,
      onSettingsChanged: window.electronAPI.onSettingsChanged,
    };
    stubDecodedVideoSize(1280, 720);
  });
  afterEach(() => {
    Object.assign(window.electronAPI, original);
    stubDecodedVideoSize(0, 0);
  });

  const laneLabels = (): string[] =>
    [...document.querySelectorAll("footer span")]
      .filter((el) => el.querySelector("svg") && el.textContent)
      .map((el) => el.textContent ?? "");
  const tracksTrigger = (): HTMLElement => screen.getByRole("button", { name: /^Tracks/ });

  const EDITED = {
    ...initialScene(30),
    items: [{ id: "clip-1", kind: "clip" as const, sourceStart: 0, sourceEnd: 30 }],
    overlays: [
      {
        id: "o1",
        kind: "text" as const,
        x: 0.4,
        y: 0.4,
        text: "still here",
        size: 19,
        color: "#000000",
        start: 0,
        end: 30,
      },
    ],
    redactions: [
      {
        id: "r1",
        kind: "cover" as const,
        start: 0,
        end: 30,
        rect: { x: 0.1, y: 0.1, w: 0.2, h: 0.2 },
        fill: "#18181b",
        label: "",
      },
    ],
    mutedRanges: [{ id: "m1", sourceStart: 3, sourceEnd: 5 }],
    zoomSegments: [
      {
        id: "z1",
        start: 1,
        end: 10,
        scale: 2,
        mode: "fixed" as const,
        anchor: { x: 0.25, y: 0.25 },
        smoothing: 0,
        origin: "manual" as const,
        trigger: null,
      },
    ],
  };

  it("draws the stored choice: a hidden lane is not on the timeline and the trigger counts it", async () => {
    fakeSettings(["zooms", "privacy"]);
    renderEditor();
    await waitForEditorLoaded();
    await waitFor(() => expect(tracksTrigger()).toHaveTextContent("Tracks 3/5"));
    expect(laneLabels()).toEqual(["Clips", "Audio"]);
  });

  it("unchecking Zooms in the popover hides the lane and saves editor.hiddenTracks", async () => {
    fakeSettings([]);
    renderEditor();
    await waitForEditorLoaded();
    fireEvent.click(tracksTrigger());
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "Zooms" }));
    await waitFor(() => expect(laneLabels()).toEqual(["Clips", "Privacy", "Audio"]));
    expect(writes).toEqual([{ editor: { hiddenTracks: ["zooms"] } }]);
    expect(tracksTrigger()).toHaveTextContent("Tracks 4/5");
  });

  it("selecting a zoom while Zooms is hidden shows the lane again, with the zoom selected", async () => {
    fakeSettings(["zooms"]);
    renderEditor();
    await waitForEditorLoaded();
    await waitFor(() => expect(laneLabels()).toEqual(["Clips", "Privacy", "Audio"]));

    // The Zoom tool adds a manual zoom at the playhead and selects it.
    fireEvent.click(screen.getByRole("button", { name: "Zoom" }));
    await screen.findByRole("heading", { name: "Zoom 1" });

    await waitFor(() => expect(laneLabels()).toContain("Zooms"));
    expect(writes).toEqual([{ editor: { hiddenTracks: [] } }]);
    expect(document.querySelector("[data-zoom-id]")).not.toBeNull();
  });

  it("adding a mute while Audio is hidden shows the Audio lane again", async () => {
    fakeSettings(["audio"]);
    renderEditor();
    await waitForEditorLoaded();
    await waitFor(() => expect(laneLabels()).not.toContain("Audio"));

    fireEvent.click(screen.getByRole("button", { name: "Audio" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Mute a section/ }));

    await waitFor(() => expect(laneLabels()).toContain("Audio"));
    expect(writes).toEqual([{ editor: { hiddenTracks: [] } }]);
  });

  it("selecting something on a lane that is shown writes nothing", async () => {
    fakeSettings(["privacy"]);
    renderEditor();
    await waitForEditorLoaded();
    fireEvent.click(screen.getByRole("button", { name: "Zoom" }));
    await screen.findByRole("heading", { name: "Zoom 1" });
    expect(writes).toEqual([]);
  });

  describe("hiding a lane clears a selection that lives on it", () => {
    const kinds: { lane: string; heading: string; select(footer: HTMLElement): void }[] = [
      {
        lane: "Privacy",
        heading: "Cover region",
        select: (footer) => fireEvent.click(footer.querySelector('[data-redaction-block="r1"]')!),
      },
      {
        lane: "Zooms",
        heading: "Zoom 1",
        select: (footer) => fireEvent.click(footer.querySelector('[data-zoom-id="z1"]')!),
      },
      {
        lane: "Audio",
        heading: "Muted section 1",
        select: (footer) => fireEvent.click(footer.querySelector('[data-mute-id="m1"]')!),
      },
      {
        lane: "Objects",
        heading: "Text",
        // The annotation's pill in its lane: a button with an icon and no text.
        select: (footer) => fireEvent.pointerDown(footer.querySelector('button[class*="_pill_"]')!),
      },
    ];

    it.each(kinds)(
      "$lane: hiding it deselects the item on it, so Delete cannot remove it unseen",
      async ({ lane, heading, select }) => {
        window.electronAPI.loadVideoEditSession = vi.fn(async () => ({
          sessionJson: serializeSession(EDITED),
          assets: [],
        }));
        fakeSettings([]);
        renderEditor();
        const footer = await waitForEditorLoaded();
        await waitFor(() => expect(laneLabels()).toContain(lane));
        select(footer);
        await screen.findByRole("heading", { name: heading });

        fireEvent.click(tracksTrigger());
        fireEvent.click(screen.getByRole("menuitemcheckbox", { name: lane }));
        await waitFor(() => expect(laneLabels()).not.toContain(lane));
        expect(screen.queryByRole("heading", { name: heading })).toBeNull();

        // The page's Delete handler now has nothing selected: everything still exports.
        fireEvent.keyDown(window, { key: "Delete" });
        startExport.mockClear();
        clickExportVideo();
        await waitFor(() => expect(startExport).toHaveBeenCalledOnce());
        const handed = (startExport.mock.calls[0] as unknown[])[0] as { scene: typeof EDITED };
        expect(handed.scene.overlays).toHaveLength(1);
        expect(handed.scene.redactions).toHaveLength(1);
        expect(handed.scene.zoomSegments).toHaveLength(1);
        expect(handed.scene.mutedRanges).toHaveLength(1);
      },
    );

    it("leaves a selection on another lane alone", async () => {
      window.electronAPI.loadVideoEditSession = vi.fn(async () => ({
        sessionJson: serializeSession(EDITED),
        assets: [],
      }));
      fakeSettings([]);
      renderEditor();
      const footer = await waitForEditorLoaded();
      await waitFor(() => expect(laneLabels()).toContain("Privacy"));
      fireEvent.click(footer.querySelector('[data-zoom-id="z1"]')!);
      await screen.findByRole("heading", { name: "Zoom 1" });
      fireEvent.click(tracksTrigger());
      fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "Privacy" }));
      await waitFor(() => expect(laneLabels()).not.toContain("Privacy"));
      expect(screen.getByRole("heading", { name: "Zoom 1" })).toBeInTheDocument();
    });
  });

  describe("hiding every lane changes no scene handed to the export (features/video-editor-timeline)", () => {
    const HIDEABLE = TRACK_KEYS.filter((key) => key !== "clips");

    /** Open the saved edit with these lanes hidden, seek into the zoom, and export. */
    async function openAndExport(hidden: string[]) {
      window.electronAPI.loadVideoEditSession = vi.fn(async () => ({
        sessionJson: serializeSession(EDITED),
        assets: [],
      }));
      fakeSettings(hidden);
      startExport.mockClear();
      renderEditor();
      await waitForEditorLoaded();
      await waitFor(() =>
        expect(tracksTrigger()).toHaveTextContent(hidden.length ? /Tracks [1-9]\/5/ : "Tracks 5/5"),
      );
      const video = document.querySelector("video") as HTMLVideoElement;
      video.currentTime = 4;
      fireEvent(video, new Event("seeked"));
      const preview = {
        overlay: screen.queryByText("still here") !== null,
        redaction: document.querySelector('[data-redaction-id="r1"]') !== null,
        // The zoomed frame is the redaction layer's parent. A missing parent must fail the
        // test, not read back as `undefined` on both sides and compare equal.
        zoom: (
          document.querySelector('[data-testid="redaction-layer"]')?.parentElement as
            | HTMLElement
            | undefined
        )?.style.transform,
      };
      clickExportVideo();
      await waitFor(() => expect(startExport).toHaveBeenCalledOnce());
      const handed = (startExport.mock.calls[0] as unknown[])[0] as { scene: unknown };
      return { preview, scene: structuredClone(handed.scene) };
    }

    it("keeps the annotation, the redaction and the zoom in the preview, and hands the export the same scene", async () => {
      const shown = await openAndExport([]);
      cleanup();
      const hidden = await openAndExport(HIDEABLE);
      expect(laneLabels()).toEqual(["Clips"]);
      // Drawn in the preview whatever the timeline shows.
      expect(shown.preview.overlay).toBe(true);
      expect(shown.preview.redaction).toBe(true);
      expect(shown.preview.zoom).toEqual(expect.stringMatching(/scale\(/));
      expect(hidden.preview.zoom).toBe(shown.preview.zoom);
      expect(hidden.preview).toEqual(shown.preview);
      // And the export is handed the same scene: nothing dropped with its lane. (Annotation
      // stroke scale follows the live preview width, which this test does not pin.)
      expect(hidden.scene).toEqual(shown.scene);
      expect(hidden.scene).toMatchObject({
        overlays: [{ id: "o1" }],
        redactions: [{ id: "r1" }],
        zoomSegments: [{ id: "z1" }],
        mutedRanges: [{ id: "m1" }],
      });
    });
  });
});

describe("VideoEditorPage — preview playback speed (NIW2-666)", () => {
  const speedButton = (): HTMLElement => screen.getByRole("button", { name: /^Playback speed/ });
  const videoEl = (): HTMLVideoElement => document.querySelector("video") as HTMLVideoElement;

  beforeEach(() => {
    captureEventSpy.mockClear();
    startExport.mockClear();
    stubDecodedVideoSize(1280, 720);
  });
  afterEach(() => {
    cleanup();
    stubDecodedVideoSize(0, 0);
  });

  it("cycles 1x, 1.5x, 2x, 0.5x, 1x and the <video> follows each rate", async () => {
    renderEditor();
    await waitForEditorLoaded();
    expect(speedButton()).toHaveTextContent("1×");
    expect(videoEl().playbackRate).toBe(1);

    const seen: Array<[string | null, number]> = [];
    for (let i = 0; i < 4; i++) {
      fireEvent.click(speedButton());
      seen.push([speedButton().textContent, videoEl().playbackRate]);
    }
    expect(seen).toEqual([
      ["1.5×", 1.5],
      ["2×", 2],
      ["0.5×", 0.5],
      ["1×", 1],
    ]);
  });

  it("keeps the rate when the element loads a new source", async () => {
    renderEditor();
    await waitForEditorLoaded();
    fireEvent.click(speedButton());
    fireEvent.click(speedButton()); // 2x
    videoEl().playbackRate = 1; // what a src change does to a real element
    fireEvent.loadedMetadata(videoEl());
    expect(videoEl().playbackRate).toBe(2);
  });

  it("reports one editor_speed_changed per change, with the speed and nothing else", async () => {
    renderEditor();
    await waitForEditorLoaded();
    fireEvent.click(speedButton());
    fireEvent.click(speedButton());
    expect(captureEventSpy.mock.calls).toEqual([
      ["editor_speed_changed", { speed: 1.5 }],
      ["editor_speed_changed", { speed: 2 }],
    ]);
  });

  it("starts at 1x again when the editor is reopened", async () => {
    renderEditor();
    await waitForEditorLoaded();
    fireEvent.click(speedButton());
    fireEvent.click(speedButton());
    expect(speedButton()).toHaveTextContent("2×");
    cleanup();

    renderEditor();
    await waitForEditorLoaded();
    expect(speedButton()).toHaveTextContent("1×");
    expect(videoEl().playbackRate).toBe(1);
    expect(captureEventSpy).toHaveBeenCalledTimes(2); // opening reports nothing
  });

  it("hands the export the same scene at 1x and at 2x", async () => {
    const exportedScene = async (clicks: number): Promise<unknown> => {
      renderEditor();
      await waitForEditorLoaded();
      for (let i = 0; i < clicks; i++) fireEvent.click(speedButton());
      startExport.mockClear();
      clickExportVideo();
      await waitFor(() => expect(startExport).toHaveBeenCalledOnce());
      const handed = (startExport.mock.calls[0] as unknown[])[0] as { scene: unknown };
      const scene = structuredClone(handed.scene);
      cleanup();
      return scene;
    };
    const at1x = await exportedScene(0);
    const at2x = await exportedScene(2);
    expect(at2x).toEqual(at1x);
    expect(JSON.stringify(at2x)).not.toMatch(/speed|playbackRate/i);
  });
});

describe("VideoEditorPage — timeline zoom (NIW2-667)", () => {
  // jsdom lays nothing out: the lane sits at x = 220 and is 1000 px wide, so the 30 s
  // recording is 33.3 px/s at fit and zooms up to 20x (2000%), whatever its duration (NIW2-675).
  const LANE_WIDTH = 1000;

  // These tests need ONE fresh clip. An earlier describe leaves a saved session on the shared
  // fake IPC, which would open the editor already cut; start every test from no session.
  let loadSession: typeof window.electronAPI.loadVideoEditSession;
  beforeEach(() => {
    loadSession = window.electronAPI.loadVideoEditSession;
    window.electronAPI.loadVideoEditSession = async () => null;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      function (this: HTMLElement) {
        const rect = (left: number, width: number): DOMRect =>
          ({
            left,
            right: left + width,
            width,
            top: 0,
            bottom: 20,
            height: 20,
            x: left,
            y: 0,
            toJSON: () => ({}),
          }) as DOMRect;
        const id = this.dataset.testid;
        if (id === "timeline-scroller") return rect(100, 120 + LANE_WIDTH);
        if (id === "lane-corner") return rect(100, 120);
        return rect(0, 0);
      },
    );
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    window.electronAPI.loadVideoEditSession = loadSession;
    stubDecodedVideoSize(0, 0);
  });

  const scroller = (): HTMLElement =>
    document.querySelector('[data-testid="timeline-scroller"]') as HTMLElement;
  const zoomIn = (): HTMLElement => screen.getByRole("button", { name: "Zoom in the timeline" });
  const fit = (): HTMLElement =>
    screen.getByRole("button", { name: "Fit the whole recording in the timeline" });
  const zoomTo4x = (): void => {
    for (let i = 0; i < 2; i++) fireEvent.click(zoomIn()); // 100% → 200% → 400%
    expect(Number(scroller().dataset.zoom)).toBeCloseTo(4, 6);
  };
  const stubCapture = (el: HTMLElement): HTMLElement => {
    el.setPointerCapture = vi.fn();
    el.hasPointerCapture = vi.fn(() => true);
    el.releasePointerCapture = vi.fn();
    return el;
  };

  it("the transport bar's + and the strip are one view: + zooms the lanes, FIT brings them back", async () => {
    renderEditor();
    await waitForEditorLoaded();
    fireEvent.click(zoomIn());
    expect(Number(scroller().dataset.zoom)).toBeCloseTo(2, 6); // one press = 200%
    fireEvent.click(zoomIn());
    expect(Number(scroller().dataset.zoom)).toBeCloseTo(4, 6);
    expect(fit()).toBeEnabled();
    fireEvent.click(fit());
    expect(scroller().dataset.zoom).toBe("1");
    expect(scroller().scrollLeft).toBe(0);
  });

  it("deleting a clip while zoomed keeps the scroll inside the shorter content", async () => {
    renderEditor();
    const footer = await waitForEditorLoaded();
    fireEvent.click(screen.getByRole("button", { name: "Forward" })); // 5 s
    await waitFor(() => expect(screen.getByText("0:05.0 / 0:30.0")).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "Split here" }));
    await waitFor(() => expect(footer.querySelectorAll(BLOCK_BUTTONS)).toHaveLength(2));
    for (let i = 0; i < 5; i++) fireEvent.click(zoomIn()); // the 5th press is already at 2000%
    const zoomBefore = Number(scroller().dataset.zoom);
    expect(zoomBefore).toBe(20);
    act(() => {
      scroller().scrollLeft = 99_999;
      fireEvent.scroll(scroller());
    });
    // The scroll really sits on the 20x maximum (19000 px), where the left edge is at 28.5 s: past
    // the 5 s that are left after the delete, so the re-clamp below has work to do.
    expect(scroller().scrollLeft).toBeCloseTo(zoomBefore * LANE_WIDTH - LANE_WIDTH, 3);
    fireEvent.click(footer.querySelectorAll(BLOCK_BUTTONS)[1]); // select the second clip (25 s)
    fireEvent.click(screen.getByRole("button", { name: "Delete segment" }));
    await waitFor(() => expect(footer.querySelectorAll(BLOCK_BUTTONS)).toHaveLength(1));
    // 5 s are left. The zoom is a factor and its cap does not depend on the duration, so the
    // view stays at 2000% (it re-fits what is left) and the scroll stays inside the content.
    const zoomAfter = Number(scroller().dataset.zoom);
    expect(zoomAfter).toBe(zoomBefore);
    expect(scroller().scrollLeft).toBeLessThanOrEqual(zoomAfter * LANE_WIDTH - LANE_WIDTH + 0.5);
  });

  // Esc runs clearSelection(), which unmounts the trim handles. The handle held pointer
  // capture, so the browser sends `lostpointercapture` to the document and the handle's own
  // "drag ended" never fires (NIW2-667 review R2-1). Split and Delete are held back while a
  // drag owns the scene, so a drag that never ends also leaves them dead.
  const startTrimDragThenEscape = async (): Promise<HTMLElement> => {
    renderEditor();
    const footer = await waitForEditorLoaded();
    zoomTo4x();
    fireEvent.click(footer.querySelectorAll(BLOCK_BUTTONS)[0]); // select the clip: its handles appear
    const end = stubCapture(
      await waitFor(() => {
        const handle = document.querySelector<HTMLElement>('[data-trim-handle="end"]');
        expect(handle).not.toBeNull();
        return handle!;
      }),
    );
    fireEvent.pointerDown(end, { pointerId: 1, clientX: 800 });
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(document.querySelector("[data-trim-handle]")).toBeNull());
    return footer;
  };

  it("Escape in the middle of a trim drag ends the drag: Split here works again", async () => {
    const footer = await startTrimDragThenEscape();
    fireEvent.click(screen.getByRole("button", { name: "Forward" })); // 5 s: inside the clip
    await waitFor(() => expect(screen.getByText("0:05.0 / 0:30.0")).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "Split here" }));
    await waitFor(() => expect(footer.querySelectorAll(BLOCK_BUTTONS)).toHaveLength(2));
  });

  it("Escape in the middle of a trim drag leaves a paused seek off screen revealed", async () => {
    await startTrimDragThenEscape();
    // The zoom buttons zoom around the centre: the lane shows 11.25..18.75 s of the 30.
    for (let i = 0; i < 5; i++) fireEvent.click(screen.getByRole("button", { name: "Forward" }));
    await waitFor(() => expect(screen.getByText("0:25.0 / 0:30.0")).toBeInTheDocument());
    // 25 s at 4x is 3333 px from the start of a 1000 px lane: unless the view scrolled to
    // follow the seek, it sits 1833 px off the right edge.
    await waitFor(() => {
      const x = (25 * Number(scroller().dataset.zoom) * LANE_WIDTH) / 30 - scroller().scrollLeft;
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThanOrEqual(LANE_WIDTH);
    });
  });

  it("starts at 1x again when the editor is reopened: the view is not saved", async () => {
    renderEditor();
    await waitForEditorLoaded();
    zoomTo4x();
    cleanup();
    renderEditor();
    await waitForEditorLoaded();
    expect(scroller().dataset.zoom).toBe("1");
  });

  it("hands the export the same scene at 1x and at 4x", async () => {
    stubDecodedVideoSize(1280, 720);
    const exportedScene = async (zoom: boolean): Promise<unknown> => {
      renderEditor();
      await waitForEditorLoaded();
      if (zoom) zoomTo4x();
      startExport.mockClear();
      clickExportVideo();
      await waitFor(() => expect(startExport).toHaveBeenCalledOnce());
      const handed = (startExport.mock.calls[0] as unknown[])[0] as { scene: unknown };
      // A fresh open mints a fresh clip id; everything else must match.
      const scene = JSON.parse(
        JSON.stringify(handed.scene).replace(/"id":"[0-9a-f-]{36}"/g, '"id":"clip"'),
      ) as unknown;
      cleanup();
      return scene;
    };
    const atFit = await exportedScene(false);
    const zoomed = await exportedScene(true);
    expect(zoomed).toEqual(atFit);
  });
});

describe("VideoEditorPage — background (NIW2-668)", () => {
  const MAGENTA = { bg: "magenta", padding: 48, radius: 16, shadow: 24 } as const;

  // The saved-session fake is shared; start each test from none, and put it back after.
  let loadSession: typeof window.electronAPI.loadVideoEditSession;
  const savedSession = (json: string | null): void => {
    window.electronAPI.loadVideoEditSession = vi.fn(async () =>
      json === null ? null : { sessionJson: json, assets: [] },
    );
  };
  beforeEach(() => {
    loadSession = window.electronAPI.loadVideoEditSession;
    savedSession(null);
    startExport.mockClear();
    stubDecodedVideoSize(1280, 720);
    // The preview frame measures itself; jsdom lays nothing out.
    vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(960);
    vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(540);
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    window.electronAPI.loadVideoEditSession = loadSession;
    stubDecodedVideoSize(0, 0);
  });

  const picture = (): HTMLElement => screen.getByTestId("preview-picture");
  const swatch = (name: string): HTMLElement => screen.getByRole("button", { name });
  const slider = (name: string): HTMLInputElement =>
    screen.getByRole("slider", { name }) as HTMLInputElement;
  const exportedArgs = async (): Promise<{
    scene: { background?: unknown };
    fingerprint: string;
  }> => {
    startExport.mockClear();
    clickExportVideo();
    await waitFor(() => expect(startExport).toHaveBeenCalledOnce());
    return (startExport.mock.calls[0] as unknown[])[0] as never;
  };

  it("shows the Background section above Detection with nothing selected: none, sliders disabled, picture fills the frame", async () => {
    renderEditor();
    await waitForEditorLoaded();
    const section = await screen.findByRole("region", { name: "Background" });
    const inspector = document.querySelector('[data-testid="editor-inspector"]')!;
    expect(inspector.contains(section)).toBe(true);
    const detection = screen.getByRole("heading", { name: "Detection" });
    expect(
      section.compareDocumentPosition(detection) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(within(section).getAllByRole("button")).toHaveLength(18);
    expect(swatch("None")).toHaveAttribute("aria-pressed", "true");
    for (const name of ["Padding", "Corners", "Shadow"]) expect(slider(name)).toBeDisabled();
    expect(slider("Padding")).toHaveValue("0");
    expect(picture().style.left).toBe("");
    expect(screen.getByTestId("preview-frame").style.getPropertyValue("--frame-bg")).toBe("");
  });

  it("choosing Magenta enables the sliders; padding 48, corners 16, shadow 24 insets the picture on the gradient", async () => {
    renderEditor();
    await waitForEditorLoaded();
    await screen.findByRole("region", { name: "Background" });
    fireEvent.click(swatch("Magenta"));
    for (const name of ["Padding", "Corners", "Shadow"]) expect(slider(name)).toBeEnabled();
    fireEvent.change(slider("Padding"), { target: { value: "48" } });
    fireEvent.change(slider("Corners"), { target: { value: "16" } });
    fireEvent.change(slider("Shadow"), { target: { value: "24" } });
    expect(screen.getByTestId("preview-frame").style.getPropertyValue("--frame-bg")).toBe(
      "linear-gradient(135deg, #ff2d6e, #a3044a)",
    );
    // 960×540 stage: 48 px at 1080 is 24 px, the radius 8 px, the picture keeps 16:9.
    expect(parseFloat(picture().style.top)).toBeCloseTo(24, 6);
    expect(parseFloat(picture().style.borderRadius)).toBeCloseTo(8, 6);
    expect(parseFloat(picture().style.height)).toBeCloseTo(492, 6);
    expect(picture().style.boxShadow).toMatch(/^0 \d/);
  });

  it("hands the export the background in the scene, and bg1 in the fingerprint; a plain scene has neither", async () => {
    renderEditor();
    await waitForEditorLoaded();
    await screen.findByRole("region", { name: "Background" });
    const plain = await exportedArgs();
    expect(plain.fingerprint).not.toMatch(/bg1/);
    cleanup();

    savedSession(serializeSession({ ...initialScene(30), background: MAGENTA }));
    renderEditor();
    await waitForEditorLoaded();
    const withBackground = await exportedArgs();
    expect(withBackground.scene.background).toEqual(MAGENTA);
    expect(withBackground.fingerprint).toMatch(/^edit:bg1:[0-9a-z]+$/);
    expect(withBackground.fingerprint).not.toBe(plain.fingerprint);
  });

  it("keeps the old fingerprint for none, even with stored numbers", async () => {
    renderEditor();
    await waitForEditorLoaded();
    const plain = await exportedArgs();
    cleanup();
    savedSession(
      serializeSession({
        ...initialScene(30),
        background: { bg: "none", padding: 48, radius: 16, shadow: 24 },
      }),
    );
    renderEditor();
    await waitForEditorLoaded();
    const stored = await exportedArgs();
    // The scene's items carry fresh ids per open, so compare what the fingerprint keys on: the
    // tag, which is absent for none.
    expect(stored.fingerprint).not.toMatch(/bg1/);
    expect(stored.fingerprint.split(":")).toHaveLength(plain.fingerprint.split(":").length);
  });

  it("restores the background when the editor is opened again", async () => {
    savedSession(serializeSession({ ...initialScene(30), background: MAGENTA }));
    renderEditor();
    await waitForEditorLoaded();
    await screen.findByRole("region", { name: "Background" });
    expect(getToasts().map((toast) => toast.message)).toContain("Restored your previous edit");
    expect(swatch("Magenta")).toHaveAttribute("aria-pressed", "true");
    expect(slider("Padding")).toHaveValue("48");
    expect(slider("Corners")).toHaveValue("16");
    expect(slider("Shadow")).toHaveValue("24");
    expect(parseFloat(picture().style.top)).toBeCloseTo(24, 6);
    expect(screen.getByTestId("preview-frame").style.getPropertyValue("--frame-bg")).toContain(
      "#ff2d6e",
    );
  });

  it("saves the background with the session", async () => {
    const save = vi.spyOn(window.electronAPI, "saveVideoEditSession");
    renderEditor();
    await waitForEditorLoaded();
    await screen.findByRole("region", { name: "Background" });
    fireEvent.click(swatch("Ocean"));
    clickExportVideo();
    await waitFor(() => expect(save).toHaveBeenCalled());
    const json = (save.mock.calls[0] as unknown[])[1] as string;
    expect(JSON.parse(json).scene.background).toMatchObject({ bg: "ocean" });
    expect(JSON.parse(json).version).toBe(1);
  });

  it("opens a session saved before backgrounds as none, edits intact", async () => {
    savedSession(SESSION_BEFORE_WEBCAM);
    renderEditor();
    const footer = await waitForEditorLoaded();
    await screen.findByRole("region", { name: "Background" });
    expect(footer.querySelector('[data-zoom-id="zoom-1"]')).not.toBeNull();
    expect(swatch("None")).toHaveAttribute("aria-pressed", "true");
    expect(slider("Padding")).toBeDisabled();
  });

  it("undo takes the background back, one step per click", async () => {
    renderEditor();
    await waitForEditorLoaded();
    await screen.findByRole("region", { name: "Background" });
    fireEvent.click(swatch("Magenta"));
    fireEvent.click(swatch("Ocean"));
    expect(swatch("Ocean")).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(swatch("Magenta")).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(swatch("None")).toHaveAttribute("aria-pressed", "true");
    expect(slider("Padding")).toBeDisabled();
  });

  it("keeps the camera-transformed content layer inside the picture, so a zoom never reaches the padding", async () => {
    savedSession(serializeSession({ ...initialScene(30), background: MAGENTA }));
    renderEditor();
    await waitForEditorLoaded();
    await screen.findByRole("region", { name: "Background" });
    // The camera transform is written to the content layer, which lives inside the picture.
    expect(picture().contains(screen.getByTestId("preview-content"))).toBe(true);
    expect(screen.getByTestId("preview-frame").contains(picture())).toBe(true);
    // That the picture clips (`overflow: hidden`) is a stylesheet fact: preview-stage-sizing.test.ts.
  });
});

describe("VideoEditorPage — Timeline guide (NIW2-679)", () => {
  it("opens on the Clips tab from the header button, and Esc closes it", async () => {
    renderEditor();
    await waitForEditorLoaded();
    // Two buttons share the name (the header's and the transport bar's `?`): the header is first.
    fireEvent.click(screen.getAllByRole("button", { name: "Timeline guide" })[0]);
    expect(screen.getByRole("tab", { selected: true })).toHaveTextContent("Clips");
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("opens on the Clips tab with H, and the shortcuts behind it stay quiet", async () => {
    renderEditor();
    await waitForEditorLoaded();
    fireEvent.keyDown(window, { key: "h" });
    expect(screen.getByRole("tab", { selected: true })).toHaveTextContent("Clips");
    // Space would toggle playback behind the modal; the guide swallows it. The control: the
    // same press, with the guide closed, does start playback.
    const play = vi
      .spyOn(HTMLMediaElement.prototype, "play")
      .mockImplementation(() => Promise.resolve());
    fireEvent.keyDown(window, { key: " " });
    expect(play).not.toHaveBeenCalled();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    fireEvent.keyDown(window, { key: " " });
    await waitFor(() => expect(play).toHaveBeenCalled());
    play.mockRestore();
  });

  it("ignores H typed with a modifier", async () => {
    renderEditor();
    await waitForEditorLoaded();
    fireEvent.keyDown(window, { key: "h", metaKey: true });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});

describe("VideoEditorPage — a saved session with an unreadable image", () => {
  const BAD = new Uint8Array([0]).buffer; // one byte: the fake decoder refuses it
  const SKIPPED_IMAGES = "Restored your edit, but some images couldn't be read and were left out";
  const GOOD = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]).buffer;
  const original = window.electronAPI.loadVideoEditSession;
  const floating = (id: string, assetId: string) => ({
    id,
    kind: "image",
    assetId,
    naturalWidth: 10,
    naturalHeight: 10,
    anchor: { kind: "source", time: 5 },
    duration: 3,
    box: { x: 0.5, y: 0.5, width: 0.5 },
    z: 0,
    fadeInMs: 0,
    fadeOutMs: 0,
  });
  /** Resolves an `Image` the way a decoder would, refusing the one-byte file. */
  const gate: { release: (() => void) | null; hold: boolean } = { release: null, hold: false };
  class PickyImage {
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    naturalWidth = 0;
    naturalHeight = 0;
    private _src = "";
    get src(): string {
      return this._src;
    }
    set src(value: string) {
      this._src = value;
      const settle = (): void => {
        if (value.includes("unreadable")) this.onerror?.();
        else {
          this.naturalWidth = 10;
          this.naturalHeight = 10;
          this.onload?.();
        }
      };
      if (gate.hold) {
        const previous = gate.release;
        gate.release = () => {
          previous?.();
          settle();
        };
      } else queueMicrotask(settle);
    }
  }
  const sessionWithImages = (...assetIds: string[]): string => {
    const scene = JSON.parse(SESSION_BEFORE_WEBCAM).scene;
    return JSON.stringify({
      version: 1,
      scene: { ...scene, media: assetIds.map((a, i) => floating(`m${i}`, a)) },
    });
  };
  let urlCount = 0;

  beforeEach(() => {
    // A toast an earlier test left behind must not pass for (or fail) these assertions.
    for (const toast of getToasts()) dismissToast(toast.id);
    urlCount = 0;
    gate.hold = false;
    gate.release = null;
    vi.stubGlobal("Image", PickyImage);
    vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => {
      urlCount += 1;
      return `blob:${(blob as Blob).size === 1 ? "unreadable" : "readable"}-${urlCount}`;
    });
  });
  afterEach(() => {
    for (const toast of getToasts()) dismissToast(toast.id);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    window.electronAPI.loadVideoEditSession = original;
  });

  it("keeps the rest of a saved session when one floating-image asset fails to restore", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    window.electronAPI.loadVideoEditSession = vi.fn(async () => ({
      sessionJson: sessionWithImages("bad", "good"),
      assets: [
        { assetId: "bad", bytes: BAD },
        { assetId: "good", bytes: GOOD },
      ],
    }));
    renderEditor();
    const footer = await waitForEditorLoaded();
    // Not the clean "Restored" toast: the next autosave would delete the image for good.
    const messages = getToasts().map((toast) => toast.message);
    expect(messages).toContain(SKIPPED_IMAGES);
    expect(messages).not.toContain("Restored your previous edit");
    expect(footer.querySelector('[data-zoom-id="zoom-1"]')).not.toBeNull();
    expect(warn).toHaveBeenCalledWith(
      "[video-editor] skipping unreadable saved asset",
      "bad",
      expect.any(Error),
    );
  });

  it("still restores the session when every saved asset is unreadable", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    window.electronAPI.loadVideoEditSession = vi.fn(async () => ({
      sessionJson: sessionWithImages("bad"),
      assets: [{ assetId: "bad", bytes: BAD }],
    }));
    renderEditor();
    const footer = await waitForEditorLoaded();
    const messages = getToasts().map((toast) => toast.message);
    expect(messages).toContain(SKIPPED_IMAGES);
    expect(messages).not.toContain("Restored your previous edit");
    expect(footer.querySelector('[data-zoom-id="zoom-1"]')).not.toBeNull();
  });

  it("warns the same way when a saved image's file is gone, not only unreadable", async () => {
    window.electronAPI.loadVideoEditSession = vi.fn(async () => ({
      sessionJson: sessionWithImages("gone"),
      assets: [],
    }));
    renderEditor();
    await waitForEditorLoaded();
    const messages = getToasts().map((toast) => toast.message);
    expect(messages).toContain(SKIPPED_IMAGES);
    expect(messages).not.toContain("Restored your previous edit");
  });

  it("keeps the clean toast when every saved image restores", async () => {
    window.electronAPI.loadVideoEditSession = vi.fn(async () => ({
      sessionJson: sessionWithImages("good"),
      assets: [{ assetId: "good", bytes: GOOD }],
    }));
    renderEditor();
    await waitForEditorLoaded();
    const messages = getToasts().map((toast) => toast.message);
    expect(messages).toContain("Restored your previous edit");
    expect(messages).not.toContain(SKIPPED_IMAGES);
  });

  it("revokes the URL of an asset that finished restoring after the editor unmounted", async () => {
    gate.hold = true;
    window.electronAPI.loadVideoEditSession = vi.fn(async () => ({
      sessionJson: sessionWithImages("good"),
      assets: [{ assetId: "good", bytes: GOOD }],
    }));
    const revoke = vi.spyOn(URL, "revokeObjectURL");
    const view = render(
      <RouterProvider
        router={createMemoryRouter([{ path: "/", element: <VideoEditorLoader source={SOURCE} /> }])}
      />,
    );
    await waitFor(() => expect(gate.release).not.toBeNull());
    view.unmount();
    revoke.mockClear();
    gate.release!();
    await waitFor(() => expect(revoke).toHaveBeenCalledWith("blob:readable-1"));
  });
});

describe("VideoEditorPage — frame captures (NIW2-764)", () => {
  const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47]).buffer;
  let libraryItems: unknown[];
  let saved: { png: ArrayBuffer; meta: Record<string, unknown> }[];
  const original = { ...window.electronAPI };

  function savedItem(
    assetId: string,
    timeSeconds: number,
    createdAt = timeSeconds,
    videoAssetId: string = SOURCE.assetId,
    sceneSourceId: string | null = null,
  ) {
    return {
      assetId,
      kind: "screenshot",
      title: "frame",
      createdAt,
      durationSeconds: 0,
      derivedFromAssetId: null,
      sourceVideoAssetId: videoAssetId,
      sourceTimeSeconds: timeSeconds,
      sourceSceneSourceId: sceneSourceId,
      local: { id: assetId, thumbnailUrl: `kaipu-media://screenshot/${assetId}` },
    };
  }

  beforeEach(() => {
    stubDecodedVideoSize(1280, 720);
    libraryItems = [];
    saved = [];
    stillCapture.busy = false;
    stillCapture.capture.mockReset();
    stillCapture.capture.mockResolvedValue({
      png: PNG,
      width: 1280,
      height: 720,
      timelineSeconds: 0,
      sourceSeconds: 83.4,
    });
    window.electronAPI.saveScreenshot = vi.fn(async (png: ArrayBuffer, meta: never) => {
      saved.push({ png, meta });
      libraryItems = [
        savedItem(
          `frame-${saved.length}`,
          (meta as { source: { timeSeconds: number } }).source.timeSeconds,
          // Taken one after another: the later save is the newer item.
          saved.length,
          (meta as { source: { videoAssetId: string } }).source.videoAssetId,
          (meta as { source: { sceneSourceId: string | null } }).source.sceneSourceId,
        ),
        ...libraryItems,
      ];
      return {} as never;
    }) as never;
    window.electronAPI.listLibraryItems = vi.fn(async () => ({
      items: libraryItems,
      vaultError: null,
      catalogVerifiedAt: null,
    })) as never;
  });

  afterEach(() => {
    stubDecodedVideoSize(0, 0);
    Object.assign(window.electronAPI, original);
    for (const t of getToasts()) dismissToast(t.id);
  });

  /** Capture frame is the top-bar camera (NIW2-768); a successful capture opens the panel. */
  async function pressCapture(): Promise<void> {
    const button = screen.getByRole("button", { name: "Capture frame" });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
  }

  it("Captures clears the selection, so Delete cannot remove an item whose inspector is hidden", async () => {
    const button = "Captures";
    renderEditor();
    const footer = await waitForEditorLoaded();
    // Counted, not fixed: other lanes may hold items an earlier test saved, and Split cuts
    // those too. The test only needs Delete to remove nothing.
    const before = footer.querySelectorAll(BLOCK_BUTTONS).length;
    fireEvent.click(screen.getByRole("button", { name: "Forward" }));
    await waitFor(() => expect(screen.getByText("0:05.0 / 0:30.0")).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "Split here" }));
    await waitFor(() =>
      expect(footer.querySelectorAll(BLOCK_BUTTONS).length).toBeGreaterThan(before),
    );
    const afterSplit = footer.querySelectorAll(BLOCK_BUTTONS).length;
    fireEvent.click(footer.querySelectorAll(BLOCK_BUTTONS)[0]);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Delete segment" })).toBeEnabled(),
    );

    fireEvent.click(screen.getByRole("button", { name: button }));

    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Delete segment" })).toBeDisabled(),
    );
    fireEvent.keyDown(document.body, { key: "Delete" });
    expect(footer.querySelectorAll(BLOCK_BUTTONS)).toHaveLength(afterSplit);
  });

  it("Retry after a failed capture captures the frame on screen now, not the failed attempt's", async () => {
    stillCapture.capture.mockRejectedValueOnce(new Error("no decodable frame"));
    renderEditor();
    await waitForEditorLoaded();
    await pressCapture();
    const toast = await waitFor(() => {
      const found = getToasts().find((t) => t.action);
      expect(found).toBeDefined();
      return found!;
    });

    fireEvent.click(screen.getByRole("button", { name: "Forward" }));
    await waitFor(() => expect(screen.getByText("0:05.0 / 0:30.0")).toBeInTheDocument());
    act(() => toast.action!.onClick());

    await waitFor(() => expect(saved).toHaveLength(1));
    expect(stillCapture.capture).toHaveBeenLastCalledWith(expect.objectContaining({ playhead: 5 }));
  });

  it("captures the frame at the playhead, saves it linked to the video, and opens the panel on it", async () => {
    renderEditor();
    await waitForEditorLoaded();

    await pressCapture();

    await waitFor(() => expect(saved).toHaveLength(1));
    expect(stillCapture.capture).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceId: "rec-1",
        videoWidth: 1280,
        videoHeight: 720,
        playhead: 0,
      }),
    );
    expect(saved[0].png).toBe(PNG);
    // The title becomes the file name: compact time, no colon. The time is the SOURCE's.
    expect(saved[0].meta).toEqual({
      title: "My recording frame 1m23s",
      manual: false,
      source: { videoAssetId: "asset-1", timeSeconds: 83.4, sceneSourceId: null },
    });
    const panel = await screen.findByTestId("captures-panel");
    await waitFor(() => expect(within(panel).getAllByTestId("capture-item")).toHaveLength(1));
    expect(within(panel).getByText("1:23.4")).toBeInTheDocument();
  });

  it("captures over a joined clip and saves it linked to the joined recording, in its own seconds", async () => {
    // features/video-editor-timeline: the opened recording is [0, 30]; "b" is joined at axis 3600
    // and the only clip
    // on the timeline, so the playhead at 0 is 0 s into b's file (axis 3600).
    const joinedScene = {
      ...initialScene(30),
      items: [{ id: "b-clip", kind: "clip" as const, sourceStart: 3600, sourceEnd: 3610 }],
      sources: [
        {
          id: "scene-b",
          assetId: "asset-b",
          title: "Second take",
          offset: 3600,
          durationSeconds: 40,
          width: 1280,
          height: 720,
        },
      ],
    };
    const loadSession = window.electronAPI.loadVideoEditSession;
    window.electronAPI.loadVideoEditSession = vi.fn(async () => ({
      sessionJson: serializeSession(joinedScene),
      assets: [],
    }));
    stillCapture.capture.mockResolvedValue({
      png: PNG,
      width: 1280,
      height: 720,
      timelineSeconds: 4,
      sourceSeconds: 3604,
    });
    try {
      renderEditor();
      await waitForEditorLoaded();
      await pressCapture();
      await waitFor(() => expect(saved).toHaveLength(1));
      expect(saved[0].meta).toMatchObject({
        manual: false,
        source: { videoAssetId: "asset-b", timeSeconds: 4, sceneSourceId: "scene-b" },
      });
      expect(stillCapture.capture).toHaveBeenCalledWith(
        expect.objectContaining({
          joined: [expect.objectContaining({ sourceId: "scene-b", title: "Second take" })],
        }),
      );
      // Only the session restore notice: no frame-capture refusal or error.
      expect(getToasts().map((toast) => toast.message)).toEqual(["Restored your previous edit"]);
    } finally {
      window.electronAPI.loadVideoEditSession = loadSession;
    }
  });

  it("titles a joined frame by its own seconds and hands the whole axis to the capture", async () => {
    const joinedScene = {
      ...initialScene(30),
      items: [{ id: "b-clip", kind: "clip" as const, sourceStart: 3600, sourceEnd: 3610 }],
      sources: [
        {
          id: "scene-b",
          assetId: "asset-b",
          title: "Second take",
          offset: 3600,
          durationSeconds: 40,
          width: 1280,
          height: 720,
        },
      ],
    };
    const loadSession = window.electronAPI.loadVideoEditSession;
    window.electronAPI.loadVideoEditSession = vi.fn(async () => ({
      sessionJson: serializeSession(joinedScene),
      assets: [],
    }));
    stillCapture.capture.mockResolvedValue({
      png: PNG,
      width: 1280,
      height: 720,
      timelineSeconds: 5,
      sourceSeconds: 3605,
    });
    try {
      renderEditor();
      await waitForEditorLoaded();
      await pressCapture();
      await waitFor(() => expect(saved).toHaveLength(1));
      // 5 s into the joined file, not the 1h00m05s of the axis it sits on.
      expect(saved[0].meta).toMatchObject({ title: "My recording frame 5s" });
      // The recordings end at 3600 + 40 on the axis: the last slide-back needs room after a
      // joined recording's webcam, so the capture gets that end and not the opened file's 30 s.
      expect(stillCapture.capture).toHaveBeenCalledWith(
        expect.objectContaining({ sourceDurationSeconds: 3640 }),
      );
    } finally {
      window.electronAPI.loadVideoEditSession = loadSession;
    }
  });

  it("a second press on the same joined frame points at the saved capture instead of saving again", async () => {
    const joinedScene = {
      ...initialScene(30),
      items: [{ id: "b-clip", kind: "clip" as const, sourceStart: 3600, sourceEnd: 3610 }],
      sources: [
        {
          id: "scene-b",
          assetId: "asset-b",
          title: "Second take",
          offset: 3600,
          durationSeconds: 40,
          width: 1280,
          height: 720,
        },
      ],
    };
    const loadSession = window.electronAPI.loadVideoEditSession;
    window.electronAPI.loadVideoEditSession = vi.fn(async () => ({
      sessionJson: serializeSession(joinedScene),
      assets: [],
    }));
    stillCapture.capture.mockResolvedValue({
      png: PNG,
      width: 1280,
      height: 720,
      timelineSeconds: 0,
      sourceSeconds: 3600,
    });
    try {
      renderEditor();
      await waitForEditorLoaded();
      await pressCapture();
      await waitFor(() => expect(saved).toHaveLength(1));
      // The saved capture of the joined recording is listed in the panel.
      const panel = await screen.findByTestId("captures-panel");
      await waitFor(() => expect(within(panel).getAllByTestId("capture-item")).toHaveLength(1));

      await pressCapture();

      await waitFor(() =>
        expect(getToasts().map((toast) => toast.message)).toContain("Already captured at 0:00.0"),
      );
      expect(saved).toHaveLength(1);
    } finally {
      window.electronAPI.loadVideoEditSession = loadSession;
    }
  });

  it("adds the next capture at the top of an open panel without reopening it", async () => {
    renderEditor();
    await waitForEditorLoaded();

    await pressCapture();
    await screen.findByTestId("captures-panel");
    await waitFor(() => expect(screen.getAllByTestId("capture-item")).toHaveLength(1));

    stillCapture.capture.mockResolvedValue({
      png: PNG,
      width: 1280,
      height: 720,
      timelineSeconds: 5,
      sourceSeconds: 5,
    });
    await pressCapture();
    await waitFor(() => expect(screen.getAllByTestId("capture-item")).toHaveLength(2));
    const times = screen.getAllByTestId("capture-item").map((el) => el.textContent);
    expect(times[0]).toContain("0:05.0");
    expect(times[1]).toContain("1:23.4");
  });

  it("links a slide frame with no time, and titles it with the timeline time", async () => {
    stillCapture.capture.mockResolvedValue({
      png: PNG,
      width: 1280,
      height: 720,
      timelineSeconds: 2,
      sourceSeconds: null,
    });
    renderEditor();
    await waitForEditorLoaded();
    await pressCapture();
    await waitFor(() => expect(saved).toHaveLength(1));
    expect(saved[0].meta).toMatchObject({ source: { videoAssetId: "asset-1", timeSeconds: null } });
    expect((saved[0].meta as { title: string }).title).toContain("frame 2s");
  });

  it("refuses while the video is still loading, like the export", async () => {
    stubDecodedVideoSize(0, 0);
    renderEditor();
    await waitForEditorLoaded();
    await pressCapture();
    await waitFor(() =>
      expect(getToasts()).toContainEqual(
        expect.objectContaining({ message: "The video is still loading. Try again in a moment." }),
      ),
    );
    expect(stillCapture.capture).not.toHaveBeenCalled();
    expect(saved).toHaveLength(0);
    // The panel was opened to press the button, and stays: nothing was saved into it.
    expect(screen.queryAllByTestId("capture-item")).toHaveLength(0);
  });

  it("says so when the capture fails, and saves nothing", async () => {
    stillCapture.capture.mockRejectedValue(new Error("worker died"));
    renderEditor();
    await waitForEditorLoaded();
    await pressCapture();
    await waitFor(() =>
      expect(getToasts()).toContainEqual(
        expect.objectContaining({ message: "Couldn't capture the frame." }),
      ),
    );
    expect(saved).toHaveLength(0);
    // The panel was opened to press the button, and stays: nothing was saved into it.
    expect(screen.queryAllByTestId("capture-item")).toHaveLength(0);
  });

  it("says so when the save fails", async () => {
    window.electronAPI.saveScreenshot = vi.fn(async () => {
      throw new Error("disk full");
    }) as never;
    renderEditor();
    await waitForEditorLoaded();
    await pressCapture();
    await waitFor(() =>
      expect(getToasts()).toContainEqual(
        expect.objectContaining({ message: "Couldn't capture the frame." }),
      ),
    );
  });

  it("disables Capture frame while a capture is running", async () => {
    stillCapture.busy = true;
    renderEditor();
    await waitForEditorLoaded();
    expect(screen.getByRole("button", { name: "Capture frame" })).toBeDisabled();
  });

  it("a capture's Add from Library opens the modal on it, and Add reads its bytes by id and adds a block", async () => {
    libraryItems = [savedItem("mine", 7), savedItem("other", 9)];
    const read = vi.fn(async () => PNG);
    window.electronAPI.readScreenshotBytes = read as never;
    vi.stubGlobal("Image", FakeImage);
    try {
      renderEditor();
      const footer = await waitForEditorLoaded();
      const before = footer.querySelectorAll(BLOCK_BUTTONS).length;
      levelsFlag.on = true;
      fireEvent.click(screen.getByRole("button", { name: "Captures" }));
      // Newest first: "other" (createdAt 9) is the first row, "mine" the second.
      const buttons = await screen.findAllByRole("button", { name: "Add from Library…" });
      expect(buttons).toHaveLength(2);
      fireEvent.click(buttons[1]);
      // The button only opens the modal: nothing is added until the Add button is pressed.
      const dialog = await screen.findByRole("alertdialog", { name: "Add from Library" });
      expect(read).not.toHaveBeenCalled();
      expect(footer.querySelectorAll(BLOCK_BUTTONS)).toHaveLength(before);
      await within(dialog).findByRole("button", { name: "Choose where it goes" });
      chooseDestination(within(dialog), /^At the start/);
      fireEvent.click(within(dialog).getByRole("button", { name: ADD_BUTTON }));
      await waitFor(() => expect(footer.querySelectorAll(BLOCK_BUTTONS)).toHaveLength(before + 1));
      expect(read).toHaveBeenCalledOnce();
      expect(read).toHaveBeenCalledWith("mine");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("does not save again at a moment that is already captured: it points at the saved one", async () => {
    // The playhead rests at 0 on the timeline, which is source second 0 here.
    libraryItems = [savedItem("dup", 0), savedItem("other", 9)];
    renderEditor();
    await waitForEditorLoaded();
    await pressCapture();
    await waitFor(() => expect(screen.getAllByTestId("capture-item")).toHaveLength(2));
    await pressCapture();
    await waitFor(() =>
      expect(getToasts()).toContainEqual(
        expect.objectContaining({ message: "Already captured at 0:00.0" }),
      ),
    );
    expect(stillCapture.capture).not.toHaveBeenCalled();
    expect(saved).toHaveLength(0);
    const highlighted = document.querySelector('[data-highlighted="true"]');
    expect(highlighted).not.toBeNull();
    expect(highlighted?.textContent).toContain("0:00.0");
  });

  it("moves a capture to the Trash only after confirming, then refreshes the list", async () => {
    libraryItems = [savedItem("mine", 7)];
    const trash = vi.fn(async (refs: Array<{ id: string; assetId: string }>) => {
      libraryItems = libraryItems.filter(
        (i) => !refs.some((ref) => ref.assetId === (i as { assetId: string }).assetId),
      );
      return refs.map((ref) => ({
        id: ref.id,
        assetId: ref.assetId,
        ok: true as const,
        entryId: "33333333-3333-4333-8333-333333333333",
      }));
    });
    window.electronAPI.trashLocalRecordings = trash as never;
    renderEditor();
    await waitForEditorLoaded();
    fireEvent.click(screen.getByRole("button", { name: "Captures" }));
    fireEvent.click(await screen.findByRole("button", { name: "Delete capture" }));
    expect(trash).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Move to Trash" }));
    await waitFor(() =>
      expect(trash).toHaveBeenCalledWith([{ id: "mine", assetId: "mine" }], "trash"),
    );
    await waitFor(() => expect(screen.queryAllByTestId("capture-item")).toHaveLength(0));
  });

  it("keeps the editor's keys quiet behind the delete confirmation", async () => {
    libraryItems = [savedItem("mine", 7)];
    renderEditor();
    await waitForEditorLoaded();
    fireEvent.click(screen.getByRole("button", { name: "Captures" }));
    fireEvent.click(await screen.findByRole("button", { name: "Delete capture" }));
    const play = vi
      .spyOn(HTMLMediaElement.prototype, "play")
      .mockImplementation(() => Promise.resolve());
    // Space would toggle playback and Escape would close the whole panel behind the dialog.
    fireEvent.keyDown(window, { key: " " });
    fireEvent.keyDown(window, { key: "Escape" });
    expect(play).not.toHaveBeenCalled();
    expect(screen.getByTestId("captures-panel")).toBeInTheDocument();
    // The control: with the dialog closed, the same Space starts playback.
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.keyDown(window, { key: " " });
    await waitFor(() => expect(play).toHaveBeenCalled());
    play.mockRestore();
  });

  it("opens from the Captures button with nothing captured, in place of the inspector", async () => {
    renderEditor();
    await waitForEditorLoaded();
    expect(screen.getByTestId("editor-inspector")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Captures" }));
    const panel = await screen.findByTestId("captures-panel");
    expect(screen.queryByTestId("editor-inspector")).toBeNull();
    expect(await within(panel).findByText(/No captures of this video yet\./)).toBeInTheDocument();
    expect(stillCapture.capture).not.toHaveBeenCalled();

    fireEvent.click(within(panel).getByRole("button", { name: "Close captures" }));
    expect(screen.queryByTestId("captures-panel")).toBeNull();
    expect(screen.getByTestId("editor-inspector")).toBeInTheDocument();
  });

  it("lists only this video's existing captures when it opens", async () => {
    libraryItems = [
      savedItem("mine", 7),
      { ...savedItem("theirs", 9), sourceVideoAssetId: "another-video" },
    ];
    renderEditor();
    await waitForEditorLoaded();
    fireEvent.click(screen.getByRole("button", { name: "Captures" }));
    await waitFor(() => expect(screen.getAllByTestId("capture-item")).toHaveLength(1));
    expect(screen.getByText("0:07.0")).toBeInTheDocument();
  });

  it("moves the playhead to a capture's moment when its image is clicked", async () => {
    libraryItems = [savedItem("mine", 7)];
    renderEditor();
    await waitForEditorLoaded();
    fireEvent.click(screen.getByRole("button", { name: "Captures" }));
    fireEvent.click(await screen.findByRole("button", { name: "Go to 0:07.0" }));
    await waitFor(() => expect(screen.getByText(/^0:07\.0 \/ /)).toBeInTheDocument());
  });

  it("moves the playhead into a joined recording's range for its capture made in its own editor", async () => {
    // A capture of the joined recording taken in that recording's own editor: no copy id.
    const joinedScene = {
      ...initialScene(30),
      items: [
        { id: "a-clip", kind: "clip" as const, sourceStart: 0, sourceEnd: 10 },
        { id: "b-clip", kind: "clip" as const, sourceStart: 3600, sourceEnd: 3610 },
      ],
      sources: [
        {
          id: "scene-b",
          assetId: "asset-b",
          title: "Second take",
          offset: 3600,
          durationSeconds: 40,
          width: 1280,
          height: 720,
        },
      ],
    };
    const loadSession = window.electronAPI.loadVideoEditSession;
    window.electronAPI.loadVideoEditSession = vi.fn(async () => ({
      sessionJson: serializeSession(joinedScene),
      assets: [],
    }));
    libraryItems = [savedItem("theirs", 4, 4, "asset-b", null)];
    try {
      renderEditor();
      await waitForEditorLoaded();
      fireEvent.click(screen.getByRole("button", { name: "Captures" }));
      fireEvent.click(await screen.findByRole("button", { name: "Go to 0:04.0" }));
      // Second 4 of the joined recording is timeline 10 + 4, not second 4 of the opened one.
      await waitFor(() => expect(screen.getByText(/^0:14\.0 \/ /)).toBeInTheDocument());
    } finally {
      window.electronAPI.loadVideoEditSession = loadSession;
    }
  });

  it("closes with Escape, and when a tool is picked", async () => {
    renderEditor();
    await waitForEditorLoaded();
    fireEvent.click(screen.getByRole("button", { name: "Captures" }));
    await screen.findByTestId("captures-panel");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByTestId("captures-panel")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Captures" }));
    await screen.findByTestId("captures-panel");
    fireEvent.keyDown(window, { key: "r" });
    expect(screen.queryByTestId("captures-panel")).toBeNull();
  });

  it("gives the column to the inspector of whatever gets selected", async () => {
    renderEditor();
    await waitForEditorLoaded();
    fireEvent.click(screen.getByRole("button", { name: "Captures" }));
    await screen.findByTestId("captures-panel");
    // Z adds a zoom at the playhead and selects it: its inspector must be visible.
    fireEvent.keyDown(window, { key: "z" });
    await waitFor(() => expect(screen.queryByTestId("captures-panel")).toBeNull());
    expect(screen.getByTestId("editor-inspector")).toBeInTheDocument();
  });
});

describe("VideoEditorPage — Add recording (NIW2-782, NIW2-790)", () => {
  const original = { ...window.electronAPI };

  /** A Library recording the editor can join (a `LibraryItem` as main lists it). */
  function recordingItem(assetId: string, title: string, createdAt: number, durationSeconds = 10) {
    return {
      assetId,
      kind: "recording",
      title,
      createdAt,
      durationSeconds,
      derivedFromAssetId: null,
      sourceVideoAssetId: null,
      sourceTimeSeconds: null,
      capture: { width: 1440, height: 1080 },
      local: { id: `${assetId}-id`, thumbnailUrl: null },
    };
  }

  let libraryItems: unknown[];
  beforeEach(() => {
    stubDecodedVideoSize(1280, 720);
    levelsFlag.on = true;
    libraryItems = [
      // The opened recording is never offered.
      recordingItem(SOURCE.assetId, SOURCE.title, 5),
      recordingItem("asset-b", "Checkout bug", 3),
      recordingItem("asset-c", "Signup flow", 4),
    ];
    window.electronAPI.listLibraryItems = vi.fn(async () => ({
      items: libraryItems,
      vaultError: null,
      catalogVerifiedAt: null,
    })) as never;
    window.electronAPI.acquireEditorSession = vi.fn(async (assetId: string) =>
      assetId === "asset-gone" ? null : `${assetId}-id`,
    ) as never;
    window.electronAPI.loadCursorTrack = vi.fn(async () => null) as never;
    window.electronAPI.closeEditorSession = vi.fn() as never;
    // jsdom plays no media: the modal's preview calls are stubbed.
    vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
    vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
  });

  afterEach(() => {
    // Unmount while the media stubs are still in place: the preview's cleanup pauses its video.
    cleanup();
    vi.restoreAllMocks();
    stubDecodedVideoSize(0, 0);
    levelsFlag.on = false;
    Object.assign(window.electronAPI, original);
    for (const toast of getToasts()) dismissToast(toast.id);
  });

  /** The modal's recording rows, by title: a row selects, the destination menu and Add below apply. */
  const row = (title: string): Promise<HTMLElement> => screen.findByRole("button", { name: title });
  // Add applies the menu's destination, which for a recording starts at after the clip.
  const addAfterCurrentClip = (): void => {
    fireEvent.click(screen.getByRole("button", { name: ADD_BUTTON }));
  };
  /** Picks one of the menu's places by the start of its label, then presses Add. */
  const addAt = (label: RegExp): void => {
    chooseDestination(screen, label);
    fireEvent.click(screen.getByRole("button", { name: ADD_BUTTON }));
  };
  const modal = (): HTMLElement => screen.getByRole("alertdialog", { name: "Add from Library" });

  it("Add recording opens the Add from Library modal with the other recordings, newest first", async () => {
    renderEditor();
    await waitForEditorLoaded();

    fireEvent.click(screen.getByRole("button", { name: "Add recording" }));

    const dialog = await screen.findByRole("alertdialog", { name: "Add from Library" });
    await waitFor(() =>
      expect(within(dialog).getAllByTestId("add-from-library-row")).toHaveLength(2),
    );
    const names = within(dialog)
      .getAllByTestId("add-from-library-row")
      .map((rowEl) => rowEl.getAttribute("aria-label"));
    expect(names).toEqual(["Signup flow", "Checkout bug"]);
    expect(within(dialog).queryByText(SOURCE.title)).toBeNull();
    // The first row is selected and previewed.
    expect(within(dialog).getByRole("heading", { name: "Signup flow" })).toBeInTheDocument();
    // The button stays lit while the modal is open.
    expect(screen.getByRole("button", { name: "Add recording" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("Add, with the default after-the-clip destination, inserts all of the selected recording after the clip under the playhead, as one undo step", async () => {
    renderEditor();
    const footer = await waitForEditorLoaded();
    expect(screen.getByText(/\/ 0:30\.0$/)).toBeInTheDocument();
    // 20 s into a single 30 s clip: after the clip under the playhead is its end.
    for (let i = 0; i < 4; i += 1) fireEvent.click(screen.getByRole("button", { name: "Forward" }));
    await waitFor(() => expect(screen.getByText("0:20.0 / 0:30.0")).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "Add recording" }));

    fireEvent.click(await row("Checkout bug"));
    addAfterCurrentClip();

    await waitFor(() => expect(screen.getByText("0:20.0 / 0:40.0")).toBeInTheDocument());
    const labels = within(footer)
      .getAllByTestId("clip-label")
      .map((label) => label.textContent);
    expect(labels).toHaveLength(2);
    expect(labels[0]).toContain(SOURCE.title);
    expect(labels[1]).toContain("Checkout bug");
    // The modal stays open for the next one, and a toast says the add landed behind it.
    expect(modal()).toBeInTheDocument();
    expect(getToasts().map((toast) => toast.message)).toContain("Added “Checkout bug”");

    fireEvent.click(screen.getByRole("button", { name: "Undo" }));

    await waitFor(() => expect(screen.getByText("0:20.0 / 0:30.0")).toBeInTheDocument());
    expect(within(footer).queryAllByTestId("clip-label")).toHaveLength(0);
    // One step undid it: the second Undo has nothing of this join left to take back.
    expect(screen.getByRole("button", { name: "Undo" })).toBeDisabled();
  });

  it("At the start puts the recording before the opened one, and At the end after it", async () => {
    renderEditor();
    const footer = await waitForEditorLoaded();
    // The playhead is in the middle of the clip, so neither is the "after current clip" place.
    fireEvent.click(screen.getByRole("button", { name: "Forward" }));
    fireEvent.click(screen.getByRole("button", { name: "Add recording" }));

    fireEvent.click(await row("Checkout bug"));
    addAt(/^At the start/);
    await waitFor(() => expect(screen.getByText(/\/ 0:40\.0$/)).toBeInTheDocument());
    fireEvent.click(await row("Signup flow"));
    addAt(/^At the end/);
    await waitFor(() => expect(screen.getByText(/\/ 0:50\.0$/)).toBeInTheDocument());

    const labels = within(footer)
      .getAllByTestId("clip-label")
      .map((label) => label.textContent);
    expect(labels).toHaveLength(3);
    expect(labels[0]).toContain("Checkout bug");
    expect(labels[1]).toContain(SOURCE.title);
    expect(labels[2]).toContain("Signup flow");
  });

  it("each insert is its own undo step", async () => {
    renderEditor();
    await waitForEditorLoaded();
    fireEvent.click(screen.getByRole("button", { name: "Add recording" }));
    fireEvent.click(await row("Checkout bug"));
    addAt(/^At the end/);
    await waitFor(() => expect(screen.getByText(/\/ 0:40\.0$/)).toBeInTheDocument());
    fireEvent.click(await row("Signup flow"));
    // The Add button keeps the destination of the last add for recordings.
    fireEvent.click(screen.getByRole("button", { name: ADD_BUTTON }));
    await waitFor(() => expect(screen.getByText(/\/ 0:50\.0$/)).toBeInTheDocument());

    fireEvent.click(screen.getByRole("button", { name: "Undo" }));

    await waitFor(() => expect(screen.getByText(/\/ 0:40\.0$/)).toBeInTheDocument());
  });

  it("names the recording in a toast when its file cannot be reached, and changes nothing", async () => {
    libraryItems = [recordingItem("asset-gone", "Lost take", 1)];
    renderEditor();
    await waitForEditorLoaded();
    fireEvent.click(screen.getByRole("button", { name: "Add recording" }));

    await row("Lost take");
    addAfterCurrentClip();

    await waitFor(() =>
      expect(getToasts().map((toast) => toast.message)).toContain(
        "Could not add Lost take: its file is not available on this device.",
      ),
    );
    expect(screen.getByText(/\/ 0:30\.0$/)).toBeInTheDocument();
  });

  it("the modal does not take the inspector's place: the right column stays", async () => {
    renderEditor();
    await waitForEditorLoaded();
    fireEvent.click(screen.getByRole("button", { name: "Add recording" }));
    await screen.findByRole("alertdialog", { name: "Add from Library" });

    expect(screen.getByTestId("editor-inspector")).toBeInTheDocument();
  });

  it("opening Add from Library pauses playback, and Space behind the modal does not start it again", async () => {
    renderEditor();
    await waitForEditorLoaded();
    fireEvent.keyDown(window, { key: " " });
    await screen.findByRole("button", { name: "Pause" });

    fireEvent.click(screen.getByRole("button", { name: "Add recording" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Add from Library" });
    expect(screen.getByRole("button", { name: "Play" })).toBeInTheDocument();

    // Behind the modal the editor's shortcuts are off: Space on a row does not toggle playback.
    fireEvent.keyDown(within(dialog).getAllByTestId("add-from-library-row")[0], { key: " " });
    await act(async () => {});
    expect(screen.getByRole("button", { name: "Play" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Pause" })).toBeNull();
  });

  it("closing the modal leaves no preview video behind", async () => {
    renderEditor();
    await waitForEditorLoaded();
    const videosBefore = document.querySelectorAll("video").length;
    fireEvent.click(screen.getByRole("button", { name: "Add recording" }));
    await screen.findByTestId("add-from-library-video");
    expect(document.querySelectorAll("video")).toHaveLength(videosBefore + 1);

    fireEvent.click(screen.getByRole("button", { name: "Close Add from Library" }));

    expect(document.querySelectorAll("video")).toHaveLength(videosBefore);
  });

  it("with timeline-levels off nothing in the editor adds a recording", async () => {
    levelsFlag.on = false;
    renderEditor();
    await waitForEditorLoaded();

    expect(screen.queryByRole("button", { name: "Add recording" })).toBeNull();
    expect(screen.queryByRole("alertdialog", { name: "Add from Library" })).toBeNull();
  });

  describe("Screenshots tab", () => {
    beforeEach(() => {
      vi.stubGlobal("Image", FakeImage);
      libraryItems = [
        ...libraryItems,
        {
          assetId: "shot-1",
          kind: "screenshot",
          title: "Pricing page",
          createdAt: 6,
          durationSeconds: 0,
          derivedFromAssetId: null,
          sourceVideoAssetId: SOURCE.assetId,
          sourceTimeSeconds: 3,
          capture: null,
          local: { id: "shot-1-id", thumbnailUrl: "kaipu-media://screenshot/shot-1-id" },
        },
        // A GIF export is not a still: it never reaches the tab.
        {
          assetId: "gif-1",
          kind: "gif",
          title: "A gif",
          createdAt: 7,
          durationSeconds: 3,
          derivedFromAssetId: null,
          sourceVideoAssetId: null,
          sourceTimeSeconds: null,
          capture: null,
          local: { id: "gif-1-id", thumbnailUrl: null },
        },
      ];
    });

    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it("a click only selects the card; Add with Over the video adds a floating image, selects it, says so and keeps the modal open", async () => {
      const read = vi.fn(async () => PNG_BYTES.buffer.slice(0) as ArrayBuffer);
      window.electronAPI.readScreenshotBytes = read as never;
      renderEditor();
      const footer = await waitForEditorLoaded();
      fireEvent.click(screen.getByRole("button", { name: "Add recording" }));
      fireEvent.click(await screen.findByRole("tab", { name: /Screenshots/ }));

      fireEvent.click(await screen.findByRole("button", { name: "Pricing page" }));
      expect(read).not.toHaveBeenCalled();
      // Over the video is what a screenshot starts at.
      expect(screen.getByRole("button", { name: "Add over the video" })).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: ADD_BUTTON }));

      await waitFor(() => expect(read).toHaveBeenCalledWith("shot-1-id"));
      // It floats: the sequence is untouched, and the new image's panel is the inspector's.
      await waitFor(() => expect(screen.getByText("Floating image")).toBeInTheDocument());
      expect(screen.getByText(/\/ 0:30\.0$/)).toBeInTheDocument();
      expect(within(footer).queryAllByTestId("clip-label")).toHaveLength(0);
      expect(modal()).toBeInTheDocument();
      // The modal covers the timeline, so a toast confirms the add.
      await waitFor(() =>
        expect(getToasts().map((toast) => toast.message)).toContain("Added “Pricing page”"),
      );
    });

    it("a sequence destination adds the screenshot as a 5 s image slide after the clip under the playhead", async () => {
      window.electronAPI.readScreenshotBytes = vi.fn(
        async () => PNG_BYTES.buffer.slice(0) as ArrayBuffer,
      ) as never;
      renderEditor();
      const footer = await waitForEditorLoaded();
      fireEvent.click(screen.getByRole("button", { name: "Add recording" }));
      fireEvent.click(await screen.findByRole("tab", { name: /Screenshots/ }));
      fireEvent.click(await screen.findByRole("button", { name: "Pricing page" }));

      addAt(/^After this clip/);

      // 30 s clip + 5 s slide, and the slide is a block after the clip.
      await waitFor(() => expect(screen.getByText(/\/ 0:35\.0$/)).toBeInTheDocument());
      const blocks = footer.querySelectorAll(BLOCK_BUTTONS);
      expect(blocks).toHaveLength(2);
      expect(blocks[0].querySelector("img")).toBeNull();
      expect(blocks[1].querySelector("img")).not.toBeNull();
      expect(getToasts().map((toast) => toast.message)).toContain("Added “Pricing page”");
      expect(modal()).toBeInTheDocument();
    });

    it("two quick Adds to the sequence keep both slides", async () => {
      window.electronAPI.readScreenshotBytes = vi.fn(
        async () => PNG_BYTES.buffer.slice(0) as ArrayBuffer,
      ) as never;
      renderEditor();
      const footer = await waitForEditorLoaded();
      fireEvent.click(screen.getByRole("button", { name: "Add recording" }));
      fireEvent.click(await screen.findByRole("tab", { name: /Screenshots/ }));
      fireEvent.click(await screen.findByRole("button", { name: "Pricing page" }));

      // Both clicks land before the first insert has rendered its commit.
      addAt(/^After this clip/);
      fireEvent.click(screen.getByRole("button", { name: ADD_BUTTON }));

      // 30 s clip + two 5 s slides: the second did not replace the first.
      await waitFor(() => expect(screen.getByText(/\/ 0:40\.0$/)).toBeInTheDocument());
      expect(footer.querySelectorAll(BLOCK_BUTTONS)).toHaveLength(3);
    });

    it("an Add whose image cannot be read leaves the next Add working", async () => {
      window.electronAPI.readScreenshotBytes = vi
        .fn(async () => PNG_BYTES.buffer.slice(0) as ArrayBuffer)
        .mockRejectedValueOnce(new Error("gone")) as never;
      renderEditor();
      const footer = await waitForEditorLoaded();
      fireEvent.click(screen.getByRole("button", { name: "Add recording" }));
      fireEvent.click(await screen.findByRole("tab", { name: /Screenshots/ }));
      fireEvent.click(await screen.findByRole("button", { name: "Pricing page" }));

      addAt(/^After this clip/);
      fireEvent.click(screen.getByRole("button", { name: ADD_BUTTON }));

      await waitFor(() => expect(screen.getByText(/\/ 0:35\.0$/)).toBeInTheDocument());
      expect(footer.querySelectorAll(BLOCK_BUTTONS)).toHaveLength(2);
    });

    it("a screenshot whose bytes cannot be read adds nothing and says so", async () => {
      window.electronAPI.readScreenshotBytes = vi.fn(async () => {
        throw new Error("gone");
      }) as never;
      renderEditor();
      await waitForEditorLoaded();
      fireEvent.click(screen.getByRole("button", { name: "Add recording" }));
      fireEvent.click(await screen.findByRole("tab", { name: /Screenshots/ }));

      fireEvent.click(await screen.findByRole("button", { name: "Pricing page" }));
      fireEvent.click(screen.getByRole("button", { name: ADD_BUTTON }));

      await waitFor(() =>
        expect(getToasts().map((toast) => toast.message)).toEqual([
          "Couldn't load the image. Try another file.",
        ]),
      );
      expect(screen.queryByText("Floating image")).toBeNull();
    });
  });
});

describe("VideoEditorPage — one right-column panel at a time (NIW2-818)", () => {
  const CURSOR_TRACK = JSON.stringify({
    version: 1,
    display: { id: "1", width: 1000, height: 600, scaleFactor: 2 },
    anchor: "exact",
    clicksAvailable: true,
    t: [0, 1000, 2000],
    x: [0.1, 0.5, 0.9],
    y: [0.1, 0.5, 0.9],
    clicks: [],
  });
  const CURSOR_SOURCE = {
    ...SOURCE,
    capture: { mode: "screen", cursorPixels: "excluded", width: 1000, height: 600, ratio: null },
  } as unknown as VideoEditorSource;
  const original = { loadCursorTrack: window.electronAPI.loadCursorTrack };

  beforeEach(() => {
    stubTranscriptionAvailability(true);
    window.electronAPI.loadCursorTrack = vi.fn(async () => CURSOR_TRACK);
  });
  afterEach(() => {
    window.electronAPI.loadCursorTrack = original.loadCursorTrack;
  });

  const transcript = (): HTMLElement | null => screen.queryByTestId("transcript-panel");
  const captures = (): HTMLElement | null => screen.queryByTestId("captures-panel");
  const cursor = (): Element | null =>
    document.querySelector('[data-ui-area="editorVideo.cursorInspector"]');
  /** The panels in the right column right now, by name. */
  const open = (): string[] =>
    [transcript() && "transcript", captures() && "captures", cursor() && "cursor"].filter(
      (name): name is string => Boolean(name),
    );
  const press = (name: string): void => {
    fireEvent.click(screen.getByRole("button", { name }));
  };

  async function renderWithCursor(): Promise<HTMLElement> {
    renderEditor(CURSOR_SOURCE);
    const footer = await waitForEditorLoaded();
    await screen.findByRole("button", { name: "Cursor" });
    return footer;
  }

  it("has no Transcript button where the engine cannot run and no transcript exists", async () => {
    stubTranscriptionAvailability(false);
    renderEditor();
    await waitForEditorLoaded();
    await act(async () => {});
    expect(screen.queryByRole("button", { name: "Transcript" })).toBeNull();
    expect(transcript()).toBeNull();
  });

  it("keeps the Transcript button where the engine cannot run but a transcript exists", async () => {
    stubTranscriptionAvailability(false);
    transcriptFile.state = "ready";
    renderEditor();
    await waitForEditorLoaded();
    press("Transcript");
    expect(open()).toEqual(["transcript"]);
  });

  it("opens the Transcript panel from the rail and closes it from the same button and from Close", async () => {
    renderEditor();
    await waitForEditorLoaded();
    press("Transcript");
    expect(open()).toEqual(["transcript"]);
    expect(screen.getByRole("button", { name: "Transcript" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    press("Transcript");
    expect(open()).toEqual([]);
    expect(screen.getByTestId("editor-inspector")).toBeInTheDocument();

    press("Transcript");
    press("Close transcript");
    expect(open()).toEqual([]);
  });

  it("opening a panel closes the one that was open, through every pair", async () => {
    await renderWithCursor();

    press("Captures");
    expect(open()).toEqual(["captures"]);
    press("Transcript");
    expect(open()).toEqual(["transcript"]);
    press("Cursor");
    expect(open()).toEqual(["cursor"]);
    press("Transcript");
    expect(open()).toEqual(["transcript"]);
    press("Captures");
    expect(open()).toEqual(["captures"]);
    press("Cursor");
    expect(open()).toEqual(["cursor"]);
    press("Captures");
    expect(open()).toEqual(["captures"]);
  });

  it("toggling the open panel's own button closes it, for each panel", async () => {
    await renderWithCursor();
    for (const name of ["Captures", "Transcript", "Cursor"]) {
      press(name);
      expect(open()).toHaveLength(1);
      press(name);
      expect(open()).toEqual([]);
    }
  });

  it("Escape and picking a tool close whichever panel is open", async () => {
    await renderWithCursor();
    for (const name of ["Captures", "Transcript", "Cursor"]) {
      press(name);
      expect(open()).toHaveLength(1);
      fireEvent.keyDown(window, { key: "Escape" });
      expect(open()).toEqual([]);

      press(name);
      expect(open()).toHaveLength(1);
      fireEvent.keyDown(window, { key: "r" });
      expect(open()).toEqual([]);
    }
  });

  it("selecting a timeline item gives the column to its inspector, over any panel", async () => {
    const footer = await renderWithCursor();
    for (const name of ["Captures", "Transcript", "Cursor"]) {
      press(name);
      expect(open()).toHaveLength(1);
      fireEvent.click(footer.querySelectorAll(BLOCK_BUTTONS)[0]);
      await waitFor(() => expect(open()).toEqual([]));
      expect(screen.getByTestId("editor-inspector")).toBeInTheDocument();
      fireEvent.keyDown(window, { key: "Escape" });
    }
  });

  it("opening the Transcript panel clears the selection, so Delete cannot remove an unseen item", async () => {
    const footer = await renderWithCursor();
    // Two segments, so deleting one is allowed.
    fireEvent.click(screen.getByRole("button", { name: "Forward" }));
    await waitFor(() => expect(screen.getByText("0:05.0 / 0:30.0")).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "Split here" }));
    await waitFor(() => expect(footer.querySelectorAll(BLOCK_BUTTONS).length).toBeGreaterThan(1));
    const before = footer.querySelectorAll(BLOCK_BUTTONS).length;
    fireEvent.click(footer.querySelectorAll(BLOCK_BUTTONS)[0]);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Delete segment" })).toBeEnabled(),
    );
    press("Transcript");
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Delete segment" })).toBeDisabled(),
    );
    fireEvent.keyDown(document.body, { key: "Delete" });
    expect(footer.querySelectorAll(BLOCK_BUTTONS)).toHaveLength(before);
  });
});

describe("VideoEditorPage — auto zoom scale follows the recorded height", () => {
  const TRACK = JSON.stringify({
    version: 1,
    display: { id: "1", width: 1000, height: 600, scaleFactor: 2 },
    anchor: "exact",
    clicksAvailable: true,
    t: [0, 30_000],
    x: [0.5, 0.5],
    y: [0.5, 0.5],
    clicks: [{ t: 10_000, x: 0.5, y: 0.5, button: 0 }],
  });
  const original = window.electronAPI.loadCursorTrack;
  beforeEach(() => {
    window.electronAPI.loadCursorTrack = vi.fn(async () => TRACK);
  });
  afterEach(() => {
    window.electronAPI.loadCursorTrack = original;
  });

  async function openedZoomScale(captureHeight: number): Promise<string> {
    renderEditor({
      ...SOURCE,
      capture: { mode: "window", width: 1000, height: captureHeight, ratio: null },
    } as VideoEditorSource);
    const footer = await waitForEditorLoaded();
    fireEvent.click(footer.querySelector("[data-zoom-id]")!);
    return (await screen.findByRole("slider", { name: "Level" })).getAttribute("aria-valuetext")!;
  }

  it("sizes the opened recording's zooms to the captured file, not the display", async () => {
    const window720 = await openedZoomScale(720);
    cleanup();
    const window1200 = await openedZoomScale(1200);
    expect(window720).not.toBe(window1200);
  });
});
