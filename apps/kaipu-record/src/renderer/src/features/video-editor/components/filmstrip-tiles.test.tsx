import { act, render } from "@testing-library/react";
import { Profiler } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __resetFilmstripStoreForTests, getFilmstripStore } from "../filmstrip-service";
import type { FilmstripBinding } from "../filmstrip-targets";
import {
  areFilmstripTilesEqual,
  FilmstripTiles,
  type FilmstripTilesProps,
} from "./filmstrip-tiles";
import type { ThumbnailTile } from "./timeline-geometry";

const entry = { sourceStart: 0, sourceEnd: 100 };
const tiles: ThumbnailTile[] = [
  { index: 0, left: 0, width: 0.5, sourceTime: 25 },
  { index: 1, left: 0.5, width: 0.5, sourceTime: 75 },
];
const bindingA: FilmstripBinding = { fileKey: "kaipu-media://a", fileOffset: 0, legacyOffset: 0 };
const bindingB: FilmstripBinding = { fileKey: "kaipu-media://b", fileOffset: 0, legacyOffset: 0 };

/** Image whose `decode()` the test resolves by hand. */
let pendingDecodes: Array<{ src: string; resolve: () => void; reject: () => void }> = [];
class FakeImage {
  src = "";
  decode(): Promise<void> {
    return new Promise((resolve, reject) => {
      pendingDecodes.push({ src: this.src, resolve, reject: () => reject(new Error("decode")) });
    });
  }
}

let urlCount = 0;

beforeEach(() => {
  pendingDecodes = [];
  urlCount = 0;
  vi.stubGlobal("Image", FakeImage);
  URL.createObjectURL = vi.fn(() => `blob:frame-${urlCount++}`);
  URL.revokeObjectURL = vi.fn();
});

afterEach(() => {
  __resetFilmstripStoreForTests();
  vi.unstubAllGlobals();
});

function imgs(container: HTMLElement): HTMLImageElement[] {
  return [...container.querySelectorAll("img")];
}

describe("FilmstripTiles", () => {
  it("shows the opening frames until the store has better ones", () => {
    const { container } = render(
      <FilmstripTiles
        tiles={tiles}
        entry={entry}
        binding={bindingA}
        legacy={[{ sourceTime: 10, url: "blob:legacy" }]}
        className="tile"
      />,
    );
    expect(imgs(container).map((i) => i.getAttribute("src"))).toEqual([
      "blob:legacy",
      "blob:legacy",
    ]);
  });

  it("renders nothing for a file with no frame at all", () => {
    const { container } = render(
      <FilmstripTiles
        tiles={tiles}
        entry={entry}
        binding={bindingA}
        legacy={[]}
        className="tile"
      />,
    );
    expect(imgs(container)).toHaveLength(0);
  });

  it("AC12: keeps the old image until the new one is decoded, then swaps, never blank", async () => {
    const { container } = render(
      <FilmstripTiles
        tiles={[tiles[0]]}
        entry={entry}
        binding={bindingA}
        legacy={[{ sourceTime: 10, url: "blob:legacy" }]}
        className="tile"
      />,
    );
    act(() => {
      getFilmstripStore().add("kaipu-media://a", { timestamp: 24, blob: new Blob(), bytes: 3 });
    });
    // The finer frame (inside the tile's own span) is the pick now, but not yet decoded.
    expect(imgs(container)).toHaveLength(1);
    expect(imgs(container)[0].getAttribute("src")).toBe("blob:legacy");
    expect(pendingDecodes.map((d) => d.src)).toEqual(["blob:frame-0"]);

    await act(async () => {
      pendingDecodes[0].resolve();
    });
    expect(imgs(container)).toHaveLength(1);
    expect(imgs(container)[0].getAttribute("src")).toBe("blob:frame-0");
    expect(imgs(container)[0].dataset.filmstripFrame).toBe("24.000");
    expect(imgs(container)[0].dataset.filmstripSpan).toBe("0.000,50.000");
    expect(imgs(container)[0].dataset.filmstripOwn).toBe("true");
  });

  it("marks a tile whose frame is outside its own span as not its own", () => {
    const { container } = render(
      <FilmstripTiles
        tiles={[tiles[1]]} // span [50, 100]
        entry={entry}
        binding={bindingA}
        legacy={[{ sourceTime: 10, url: "blob:legacy" }]}
        className="tile"
      />,
    );
    expect(imgs(container)[0].dataset.filmstripOwn).toBe("false");
  });

  it("keeps the image on screen when the new one cannot be decoded", async () => {
    const { container } = render(
      <FilmstripTiles
        tiles={[tiles[0]]}
        entry={entry}
        binding={bindingA}
        legacy={[{ sourceTime: 10, url: "blob:legacy" }]}
        className="tile"
      />,
    );
    act(() => {
      getFilmstripStore().add("kaipu-media://a", { timestamp: 24, blob: new Blob(), bytes: 3 });
    });
    await act(async () => {
      pendingDecodes[0].reject();
    });
    expect(imgs(container)[0].getAttribute("src")).toBe("blob:legacy");
  });

  it("re-renders only the tiles of the file whose frame arrived", () => {
    const rendersA: string[] = [];
    const rendersB: string[] = [];
    render(
      <>
        <Profiler id="a" onRender={(id) => rendersA.push(id)}>
          <FilmstripTiles
            tiles={tiles}
            entry={entry}
            binding={bindingA}
            legacy={[]}
            className="t"
          />
        </Profiler>
        <Profiler id="b" onRender={(id) => rendersB.push(id)}>
          <FilmstripTiles
            tiles={tiles}
            entry={entry}
            binding={bindingB}
            legacy={[]}
            className="t"
          />
        </Profiler>
      </>,
    );
    const a0 = rendersA.length;
    const b0 = rendersB.length;
    act(() => {
      getFilmstripStore().add("kaipu-media://a", { timestamp: 10, blob: new Blob(), bytes: 3 });
    });
    expect(rendersA.length).toBeGreaterThan(a0);
    expect(rendersB.length).toBe(b0);
  });

  it("AC10: a cleared store empties the tiles", () => {
    const { container } = render(
      <FilmstripTiles tiles={tiles} entry={entry} binding={bindingA} legacy={[]} className="t" />,
    );
    act(() => {
      getFilmstripStore().add("kaipu-media://a", { timestamp: 10, blob: new Blob(), bytes: 3 });
    });
    expect(imgs(container).length).toBeGreaterThan(0);
    act(() => {
      getFilmstripStore().clear();
    });
    expect(imgs(container)).toHaveLength(0);
  });

  it("a webcam tile outside the footage stays empty", () => {
    const { container } = render(
      <FilmstripTiles
        tiles={tiles}
        entry={entry}
        binding={{ fileKey: "kaipu-media://w", fileOffset: 10, legacyOffset: 10 }}
        legacy={[{ sourceTime: 20, url: "blob:cam" }]}
        covered={{ start: 10, end: 40 }}
        className="t"
      />,
    );
    // Tile 0's centre is source 25 (inside [10, 40)); tile 1's is 75 (outside).
    expect(imgs(container)).toHaveLength(1);
  });

  it("Z5: falls back to the opening frame when a replacement cannot be decoded, instead of keeping a URL that may be revoked", async () => {
    const { container } = render(
      <FilmstripTiles
        tiles={[tiles[0]]}
        entry={entry}
        binding={bindingA}
        legacy={[{ sourceTime: 10, url: "blob:legacy" }]}
        className="tile"
      />,
    );
    act(() => {
      getFilmstripStore().add("kaipu-media://a", { timestamp: 24, blob: new Blob(), bytes: 3 });
    });
    await act(async () => {
      pendingDecodes[0].resolve();
    });
    expect(imgs(container)[0].getAttribute("src")).toBe("blob:frame-0");

    // A frame closer to the tile's centre arrives; its URL is revoked before it decodes.
    act(() => {
      getFilmstripStore().add("kaipu-media://a", { timestamp: 25.4, blob: new Blob(), bytes: 3 });
      getFilmstripStore().flush(); // not held back by the 150 ms publish batch
    });
    expect(pendingDecodes.map((d) => d.src)).toEqual(["blob:frame-0", "blob:frame-1"]);
    await act(async () => {
      pendingDecodes[1].reject();
    });
    expect(imgs(container)[0].getAttribute("src")).toBe("blob:legacy");
    expect(imgs(container)[0].dataset.filmstripOwn).toBe("false");
  });

  it("Z5: the fallback does not start another decode of the broken URL", async () => {
    const props = {
      tiles: [tiles[0]],
      entry,
      binding: bindingA,
      legacy: [{ sourceTime: 10, url: "blob:legacy" }],
    };
    const { container, rerender } = render(<FilmstripTiles {...props} className="tile" />);
    act(() => {
      getFilmstripStore().add("kaipu-media://a", { timestamp: 24, blob: new Blob(), bytes: 3 });
    });
    await act(async () => {
      pendingDecodes[0].resolve();
    });
    act(() => {
      getFilmstripStore().add("kaipu-media://a", { timestamp: 25.4, blob: new Blob(), bytes: 3 });
      getFilmstripStore().flush(); // not held back by the 150 ms publish batch
    });
    await act(async () => {
      pendingDecodes[1].reject();
    });
    const decodes = pendingDecodes.length;
    rerender(<FilmstripTiles {...props} className="other" />);
    await act(async () => {});
    expect(pendingDecodes).toHaveLength(decodes);
    expect(imgs(container)[0].getAttribute("src")).toBe("blob:legacy");
  });

  it("Z1: a frame at or before a tile the decoder reported empty is its own time", async () => {
    const { container } = render(
      <FilmstripTiles
        tiles={[{ index: 0, left: 0, width: 0.001, sourceTime: 9.75 }]} // span [9.74, 9.76]
        entry={{ sourceStart: 0, sourceEnd: 20 }}
        binding={bindingA}
        legacy={[]}
        className="tile"
      />,
    );
    act(() => {
      getFilmstripStore().add("kaipu-media://a", { timestamp: 9.733, blob: new Blob(), bytes: 3 });
    });
    // The tile mounts with the frame already in hand: nothing to decode first.
    expect(imgs(container)[0].dataset.filmstripOwn).toBe("false");
    act(() => {
      getFilmstripStore().addEmptySpans("kaipu-media://a", [{ start: 9.73, end: 9.77 }]);
    });
    expect(imgs(container)[0].dataset.filmstripFrame).toBe("9.733");
    expect(imgs(container)[0].dataset.filmstripOwn).toBe("true");
  });
});

describe("areFilmstripTilesEqual (Z6)", () => {
  const base: FilmstripTilesProps = {
    tiles: [
      { index: 0, left: 0, width: 0.5, sourceTime: 25 },
      { index: 1, left: 0.5, width: 0.5, sourceTime: 75 },
    ],
    entry,
    binding: bindingA,
    legacy: [],
    className: "tile",
  };

  it("ignores fresh arrays and objects that hold the same tiles", () => {
    expect(
      areFilmstripTilesEqual(base, {
        ...base,
        tiles: base.tiles.map((t) => ({ ...t })),
        entry: { ...entry },
        binding: { ...bindingA },
      }),
    ).toBe(true);
  });

  it.each([
    ["the tile count", { ...base, tiles: [...base.tiles, base.tiles[0]] }],
    ["a tile's position", { ...base, tiles: [{ ...base.tiles[0], left: 0.1 }, base.tiles[1]] }],
    ["the entry bounds", { ...base, entry: { sourceStart: 1, sourceEnd: 100 } }],
    ["the file", { ...base, binding: bindingB }],
    ["the file offset", { ...base, binding: { ...bindingA, fileOffset: 3 } }],
    ["the legacy frames", { ...base, legacy: [] }],
    ["the covered range", { ...base, covered: { start: 0, end: 5 } }],
    ["the class", { ...base, className: "other" }],
  ])("is not equal when %s changes", (_name, next) => {
    expect(areFilmstripTilesEqual(base, next)).toBe(false);
  });

  it("compares the covered range by value", () => {
    const a = { ...base, covered: { start: 0, end: 5 } };
    expect(areFilmstripTilesEqual(a, { ...a, covered: { start: 0, end: 5 } })).toBe(true);
  });
});
