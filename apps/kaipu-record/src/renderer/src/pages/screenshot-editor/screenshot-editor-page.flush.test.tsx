import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dismissToast, getToasts } from "@renderer/ui/toast-store";
import type { ImageSource } from "@renderer/features/screenshots/image-source";
import type { CanvasReadResult } from "@shared/types/screenshot-canvas";
import { buildCanvasDoc } from "@renderer/features/screenshots/annotations/canvas-doc";
import type { Scene } from "@renderer/features/screenshots/annotations";
import { ScreenshotEditor } from "./screenshot-editor-page";
import {
  flushForClose,
  prepareForSwitch,
  switchFlushers,
} from "@renderer/features/workspaces/prepare-switch";

// Exits that skip the router guard (closing the window, a workspace switch) and the exports that
// follow a crop: each must write what the stage shows, and a save must leave the shot clean.

vi.mock("@renderer/features/analytics/use-flag", () => ({
  useFlag: (name: string) => name === "image-canvas",
}));
const exportScene = vi.hoisted(() => vi.fn());
vi.mock("@renderer/features/screenshots/export", () => ({
  exportScene,
  clearExportCache: vi.fn(),
}));
vi.mock("@renderer/features/screenshots/annotations/redaction", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@renderer/features/screenshots/annotations/redaction")
  >()),
  bakeRedactions: vi.fn(async (bytes: ArrayBuffer) => bytes),
  bakeCanvasRedactions: vi.fn(async (base: ArrayBuffer, assets: Record<string, ArrayBuffer>) => ({
    base,
    assets,
  })),
}));

// jsdom cannot decode: a pasted file decodes to a fixed 200 x 100 PNG.
const pastedPng = new Uint8Array([7, 7, 7]).buffer;
vi.mock("@renderer/features/editor/paste-image", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@renderer/features/editor/paste-image")>()),
  decodeToPng: vi.fn(async () => ({ png: pastedPng, width: 200, height: 100 })),
}));

const originalRect = Element.prototype.getBoundingClientRect;
const flatBytes = new Uint8Array([1, 2, 3]).buffer;
const assetBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9]).buffer;
const LOCAL: ImageSource = {
  kind: "local",
  id: "shot-1",
  assetId: "a-shot-1",
  title: "Shot",
};
const FRAME = {
  bg: "none",
  padding: 0,
  radius: 0,
  shadow: 0,
} as Scene["beautify"];

/** The stored document of a 400 x 400 base with the given base view. */
const stored = (view: Partial<Scene>): CanvasReadResult =>
  ({
    docJson: JSON.stringify(
      buildCanvasDoc(
        { beautify: FRAME, annotations: [], ...view },
        { pixelWidth: 400, pixelHeight: 400 },
      ),
    ),
    assets: { base: assetBytes },
  }) as CanvasReadResult;

const readCanvas = vi.fn();
beforeEach(async () => {
  const base = await window.electronAPI.getSettings();
  window.electronAPI.getSettings = vi.fn(async () => ({
    ...base,
    screenshotCopy: "manual" as const,
  }));
  URL.createObjectURL = vi.fn(() => "blob:asset");
  URL.revokeObjectURL = vi.fn();
  exportScene.mockReset();
  exportScene.mockResolvedValue(new ArrayBuffer(1));
  readCanvas.mockReset();
  window.electronAPI.readScreenshotCanvas = readCanvas as never;
  window.electronAPI.readScreenshotBytes = vi.fn(async () => flatBytes);
  // A 400 px asset shown at 200 px: scale 2.
  for (const prop of ["clientWidth", "clientHeight"]) {
    Object.defineProperty(HTMLElement.prototype, prop, {
      configurable: true,
      get: () => 200,
    });
  }
  for (const prop of ["naturalWidth", "naturalHeight"]) {
    Object.defineProperty(HTMLImageElement.prototype, prop, {
      configurable: true,
      get: () => 400,
    });
  }
  Element.prototype.setPointerCapture = vi.fn();
  Element.prototype.getBoundingClientRect = () =>
    ({
      left: 0,
      top: 0,
      width: 200,
      height: 200,
      right: 200,
      bottom: 200,
      x: 0,
      y: 0,
    }) as DOMRect;
});
afterEach(() => {
  getToasts().forEach((x) => dismissToast(x.id));
  for (const prop of ["clientWidth", "clientHeight"]) {
    Reflect.deleteProperty(HTMLElement.prototype, prop);
  }
  for (const prop of ["naturalWidth", "naturalHeight"]) {
    Reflect.deleteProperty(HTMLImageElement.prototype, prop);
  }
  Element.prototype.getBoundingClientRect = originalRect;
  Reflect.deleteProperty(Element.prototype, "setPointerCapture");
});

async function open(view: Partial<Scene>) {
  readCanvas.mockResolvedValue(stored(view));
  const router = createMemoryRouter(
    [
      { path: "/editor/image/:id", element: <ScreenshotEditor source={LOCAL} /> },
      { path: "/", element: <div>capture</div> },
      { path: "/editor", element: <div>editor home</div> },
    ],
    { initialEntries: ["/editor/image/shot-1"] },
  );
  render(<RouterProvider router={router} />);
  fireEvent.load(await screen.findByRole("img"));
  return router;
}
const label = () => screen.getByTestId("export-box-label");
const surface = () => screen.getByTestId("canvas-hit-surface");

/** Drag one point to another on the layer (the layer is 200 x 200 px here). */
function drag(from: [number, number], to: [number, number]): void {
  fireEvent.pointerDown(surface(), {
    clientX: from[0],
    clientY: from[1],
    button: 0,
  });
  fireEvent.pointerMove(surface(), { clientX: to[0], clientY: to[1] });
  fireEvent.pointerUp(surface(), { clientX: to[0], clientY: to[1] });
}

async function cropBaseToTopLeftQuarter(): Promise<void> {
  fireEvent.doubleClick(surface(), { clientX: 100, clientY: 100 });
  await screen.findByTestId("crop-window");
  // The whole base's se corner is (200, 200): drag it to the middle.
  drag([200, 200], [100, 100]);
}

const saved = { id: "shot-1", assetId: "a-shot-1", title: "Shot" };
const FAR_BEFORE_DEBOUNCE = { timeout: 500 };

describe("closing the window", () => {
  it("writes an edit that is still inside the autosave debounce", async () => {
    const save = vi.fn(async () => saved);
    window.electronAPI.saveScreenshot = save as never;
    await open({});
    await cropBaseToTopLeftQuarter();
    fireEvent.keyDown(window, { key: "Enter" });
    await waitFor(() => expect(label()).toHaveTextContent("200 × 200 px"));
    expect(save).not.toHaveBeenCalled();
    window.dispatchEvent(new Event("beforeunload"));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1), FAR_BEFORE_DEBOUNCE);
  });

  it("commits and writes a crop window that was never finished", async () => {
    const save = vi.fn(async () => saved);
    window.electronAPI.saveScreenshot = save as never;
    await open({});
    await cropBaseToTopLeftQuarter();
    window.dispatchEvent(new Event("beforeunload"));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1), FAR_BEFORE_DEBOUNCE);
    expect((exportScene.mock.calls[0][1].scene as Scene).baseCrop).toEqual({
      x: 0,
      y: 0,
      w: 0.5,
      h: 0.5,
    });
  });

  it("writes nothing for a clean shot, and never raises the browser prompt", async () => {
    const save = vi.fn(async () => saved);
    window.electronAPI.saveScreenshot = save as never;
    await open({});
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    await new Promise((r) => setTimeout(r, 50));
    expect(save).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
  });
});

describe("the close handshake from main", () => {
  it("holds the close until a crop still being edited is committed and written", async () => {
    let finishSave!: (value: typeof saved) => void;
    const save = vi.fn(
      () =>
        new Promise<typeof saved>((resolve) => {
          finishSave = resolve;
        }),
    );
    window.electronAPI.saveScreenshot = save as never;
    await open({});
    await cropBaseToTopLeftQuarter();
    let released = false;
    const closing = flushForClose(switchFlushers()).then(() => (released = true));

    // The crop commits and the save starts, but the window must not be released before it ends.
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1), FAR_BEFORE_DEBOUNCE);
    await new Promise((r) => setTimeout(r, 30));
    expect(released).toBe(false);
    expect((exportScene.mock.calls[0][1].scene as Scene).baseCrop).toEqual({
      x: 0,
      y: 0,
      w: 0.5,
      h: 0.5,
    });

    finishSave(saved);
    await closing;
    expect(released).toBe(true);
  });

  it("does not release the close while an edit made during any save is unwritten", async () => {
    const finishers: Array<(value: typeof saved) => void> = [];
    const save = vi.fn(
      () =>
        new Promise<typeof saved>((resolve) => {
          finishers.push(resolve);
        }),
    );
    window.electronAPI.saveScreenshot = save as never;
    await open({});
    await cropBaseToTopLeftQuarter();
    let released = false;
    const closing = flushForClose(switchFlushers()).then(() => (released = true));

    // An edit lands during each of the first three saves, so the fourth is the one that is clean.
    let from = 100;
    for (let n = 1; n <= 3; n += 1) {
      await waitFor(() => expect(save).toHaveBeenCalledTimes(n), FAR_BEFORE_DEBOUNCE);
      fireEvent.doubleClick(surface(), { clientX: from / 2, clientY: from / 2 });
      await screen.findByTestId("crop-window");
      drag([from, from], [from / 2, from / 2]);
      from /= 2;
      finishers[n - 1](saved);
    }
    await waitFor(() => expect(save).toHaveBeenCalledTimes(4), FAR_BEFORE_DEBOUNCE);
    expect(released).toBe(false);
    finishers[3](saved);
    await closing;
    expect(released).toBe(true);
  });

  it("holds the close for an edit still inside the autosave debounce", async () => {
    const save = vi.fn(async () => saved);
    window.electronAPI.saveScreenshot = save as never;
    await open({});
    await cropBaseToTopLeftQuarter();
    fireEvent.keyDown(window, { key: "Enter" });
    await waitFor(() => expect(label()).toHaveTextContent("200 × 200 px"));
    expect(save).not.toHaveBeenCalled();

    await flushForClose(switchFlushers());
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("releases the close at once for a clean shot, with nothing written", async () => {
    const save = vi.fn(async () => saved);
    window.electronAPI.saveScreenshot = save as never;
    await open({});
    await flushForClose(switchFlushers());
    expect(save).not.toHaveBeenCalled();
  });
});

describe("a workspace switch", () => {
  it("flushes the pending edit before the editor is left", async () => {
    const save = vi.fn(async () => saved);
    window.electronAPI.saveScreenshot = save as never;
    await open({});
    await cropBaseToTopLeftQuarter();
    fireEvent.keyDown(window, { key: "Enter" });
    await waitFor(() => expect(label()).toHaveTextContent("200 × 200 px"));
    await act(async () => {
      await Promise.all([...switchFlushers()].map((flush) => flush()));
    });
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("waits for a rename that is still moving the file, then saves under the new id", async () => {
    let finishRename!: () => void;
    window.electronAPI.renameLocalRecording = vi.fn(
      () =>
        new Promise((resolve) => {
          finishRename = () =>
            resolve({
              recording: { id: "shot-2", assetId: "a-shot-1" },
              outcome: "renamed",
            });
        }),
    ) as never;
    const save = vi.fn(async () => ({ ...saved, id: "shot-2" }));
    window.electronAPI.saveScreenshot = save as never;
    await open({});
    await cropBaseToTopLeftQuarter();
    fireEvent.keyDown(window, { key: "Enter" });
    await waitFor(() => expect(label()).toHaveTextContent("200 × 200 px"));
    const title = screen.getByRole("textbox", { name: /title/i });
    fireEvent.change(title, { target: { value: "Renamed" } });
    fireEvent.blur(title);
    await waitFor(() => expect(window.electronAPI.renameLocalRecording).toHaveBeenCalled());
    const flushed = act(async () => {
      await Promise.all([...switchFlushers()].map((flush) => flush()));
    });
    // The save must not run while the file is moving.
    await new Promise((r) => setTimeout(r, 30));
    expect(save).not.toHaveBeenCalled();
    finishRename();
    await flushed;
    expect(save).toHaveBeenCalledTimes(1);
    expect((save.mock.calls[0] as unknown[])[1]).toMatchObject({
      overwriteId: "shot-2",
    });
  });
});

describe("the Export popover after a crop", () => {
  it("opening it commits a crop window still being edited", async () => {
    await open({});
    await cropBaseToTopLeftQuarter();
    expect(screen.getByTestId("crop-window")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Export" }));
    await waitFor(() => expect(screen.queryByTestId("crop-window")).toBeNull());
    await waitFor(() => expect(label()).toHaveTextContent("200 × 200 px"));
  });
});

describe("Save right after a crop", () => {
  it("leaves the shot clean: no second, redundant autosave follows", async () => {
    const save = vi.fn(async () => saved);
    window.electronAPI.saveScreenshot = save as never;
    await open({});
    await cropBaseToTopLeftQuarter();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    const overwrite = screen.queryByRole("button", { name: /overwrite/i });
    if (overwrite) fireEvent.click(overwrite);
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    await new Promise((r) => setTimeout(r, 1200));
    expect(save).toHaveBeenCalledTimes(1);
  });
});

describe("a workspace switch through the router", () => {
  it("saves once, then leaves: the guard does not see the shot as dirty again", async () => {
    const save = vi.fn(async () => saved);
    window.electronAPI.saveScreenshot = save as never;
    const router = await open({});
    await cropBaseToTopLeftQuarter();
    fireEvent.keyDown(window, { key: "Enter" });
    await waitFor(() => expect(label()).toHaveTextContent("200 × 200 px"));
    let ready = false;
    await act(async () => {
      ready = await prepareForSwitch(router, switchFlushers());
    });
    expect(ready).toBe(true);
    expect(save).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.getByText("editor home")).toBeInTheDocument());
    expect(save).toHaveBeenCalledTimes(1);
  });
});
