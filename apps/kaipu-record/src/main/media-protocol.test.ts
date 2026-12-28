import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mediaUrl } from "@shared/media-url";
import { LibraryVault } from "./library/library-vault";
import { trashThumbnailPath } from "./library/vault-trash";

const state = vi.hoisted(() => ({
  handler: null as null | ((request: Request) => Promise<Response>),
  directory: "",
  /** Files the (mocked) provider has evicted; null: the active workspace is not synced. */
  evicted: null as null | Set<string>,
  /** The (mocked) probe itself fails. */
  probeFails: false,
  streams: [] as string[],
}));

vi.mock("node:fs", async (importActual) => {
  const actual = await importActual<typeof import("node:fs")>();
  return {
    ...actual,
    createReadStream: (path: string, options?: unknown) => {
      state.streams.push(path);
      return actual.createReadStream(path, options as never);
    },
  };
});

vi.mock("electron", () => ({
  protocol: {
    registerSchemesAsPrivileged: vi.fn(),
    handle: vi.fn((_scheme: string, handler: (request: Request) => Promise<Response>) => {
      state.handler = handler;
    }),
  },
}));

const currentTestVault = () =>
  new LibraryVault(
    state.directory,
    "ws-a",
    undefined,
    state.evicted
      ? async (paths: string[]) => new Set(paths.filter((p) => state.evicted!.has(p)))
      : null,
  );

vi.mock("./library", () => ({
  recordingFilePath: (id: string) => currentTestVault().mediaFilePath(id),
  screenshotFilePath: (id: string) => currentTestVault().mediaFilePath(id),
  thumbnailFilePath: (id: string) => join(state.directory, ".kaipu", `${id}.jpg`),
  trashThumbnailFilePath: (id: string) => trashThumbnailPath(currentTestVault(), id),
  webcamFilePath: (id: string) => new LibraryVault(state.directory).webcamFilePath(id),
}));

vi.mock("./workspaces", () => ({
  activeWorkspace: () => ({ id: "ws-a" }),
  activeEvictionProbe: () =>
    state.evicted
      ? async (paths: string[]) => {
          if (state.probeFails) throw new Error("probe failed");
          return new Set(paths.filter((p) => state.evicted!.has(p)));
        }
      : null,
}));

import { registerMediaProtocol } from "./media-protocol";

const get = (url: string): Promise<Response> => state.handler!(new Request(url));

describe("kaipu-media:// handler (NIW2-560: ids are file names derived from titles)", () => {
  beforeEach(async () => {
    state.directory = await mkdtemp(join(tmpdir(), "kaipu-media-"));
    registerMediaProtocol();
  });
  afterEach(async () => {
    await rm(state.directory, { recursive: true, force: true });
  });

  it.each(["Demo #1", "50% done", "What? Why", "a%2Fb"])(
    "serves the item named %j, not a prefix of it",
    async (id) => {
      await writeFile(join(state.directory, `${id}.png`), `bytes of ${id}`);
      // A decoy that an unencoded URL would address ("Demo " for "Demo #1").
      await writeFile(join(state.directory, "Demo .png"), "decoy");
      const response = await get(mediaUrl("screenshot", id, { v: "1", w: "ws-a" }));
      expect(response.status).toBe(200);
      expect(await response.text()).toBe(`bytes of ${id}`);
    },
  );

  it("serves a thumbnail under an id with reserved URL characters", async () => {
    await mkdir(join(state.directory, ".kaipu"), { recursive: true });
    await writeFile(join(state.directory, ".kaipu", "Demo #1.jpg"), "poster");
    const response = await get(mediaUrl("thumb", "Demo #1"));
    expect(await response.text()).toBe("poster");
  });

  it("answers 404 to an encoded id stamped for another workspace", async () => {
    await writeFile(join(state.directory, "Demo #1.png"), "bytes");
    const response = await get(mediaUrl("screenshot", "Demo #1", { w: "ws-b" }));
    expect(response.status).toBe(404);
  });

  it("answers 400 to a malformed escape instead of throwing", async () => {
    await expect(get("kaipu-media://recording/%E0%A4%A")).resolves.toMatchObject({ status: 400 });
  });

  it("answers 400 to an id that would leave the vault", async () => {
    await expect(get("kaipu-media://recording/..%2F..%2Fsecret")).resolves.toMatchObject({
      status: 400,
    });
  });
});

describe("kaipu-media:// refuses an evicted file (synced folders, decision 15)", () => {
  beforeEach(async () => {
    state.directory = await mkdtemp(join(tmpdir(), "kaipu-media-evicted-"));
    state.streams = [];
    registerMediaProtocol();
  });
  afterEach(async () => {
    state.evicted = null;
    state.probeFails = false;
    await rm(state.directory, { recursive: true, force: true });
  });

  it.each([
    ["screenshot", "Shot", "Shot.png"],
    ["thumb", "Clip", join(".kaipu", "Clip.jpg")],
    ["recording", "Clip", "Clip.mp4"],
    ["webcam", "Clip", join(".kaipu", "Clip.webcam.mp4")],
  ] as const)("answers 409 for an evicted %s and opens no read stream", async (kind, id, file) => {
    await mkdir(join(state.directory, ".kaipu"), { recursive: true });
    await writeFile(join(state.directory, file), "placeholder");
    state.evicted = new Set([join(state.directory, file)]);
    const response = await get(mediaUrl(kind, id, { w: "ws-a" }));
    expect(response.status).toBe(409);
    expect(state.streams).toEqual([]);
  });

  it("answers 409 and opens no read stream when the probe itself fails", async () => {
    await writeFile(join(state.directory, "Clip.mp4"), "placeholder");
    state.evicted = new Set();
    state.probeFails = true;
    const response = await get(mediaUrl("recording", "Clip", { w: "ws-a" }));
    expect(response.status).toBe(409);
    expect(state.streams).toEqual([]);
  });

  it("serves a local file of a synced workspace", async () => {
    await writeFile(join(state.directory, "Shot.png"), "bytes");
    state.evicted = new Set();
    const response = await get(mediaUrl("screenshot", "Shot", { w: "ws-a" }));
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("bytes");
  });

  it("refuses symlinks in a synced workspace even when a .not-a-file symlink also exists, while serving regular outside photos", async () => {
    const elsewhere = await mkdtemp(join(tmpdir(), "kaipu-elsewhere-"));
    try {
      await writeFile(join(elsewhere, "secret.mp4"), "secret");
      await symlink(join(elsewhere, "secret.mp4"), join(state.directory, "clip.mp4"));
      await symlink(join(elsewhere, "secret.mp4"), join(state.directory, "clip.mp4.not-a-file"));
      await writeFile(join(state.directory, "Photo.JPG"), "regular-outside-photo");
      state.evicted = new Set();

      const refused = await get(mediaUrl("recording", "clip", { w: "ws-a" }));
      expect(refused.status).toBe(404);
      expect(state.streams).toEqual([]);

      const photo = await get(mediaUrl("screenshot", "Photo", { w: "ws-a" }));
      expect(photo.status).toBe(200);
      expect(await photo.text()).toBe("regular-outside-photo");
    } finally {
      await rm(elsewhere, { recursive: true, force: true });
    }
  });
});

describe("kaipu-media://trash-thumb/<entryId> (features/library-trash)", () => {
  const entryId = "55555555-5555-4555-8555-555555555555";

  async function seedEntry(
    mediaKind: "recording" | "screenshot",
    options: { thumbnail?: boolean } = {},
  ): Promise<{ entry: string; media: string; thumb: string }> {
    const id = mediaKind === "screenshot" ? "Shot" : "Clip";
    const ext = mediaKind === "screenshot" ? "png" : "mp4";
    const entry = join(state.directory, ".kaipu", "trash", entryId);
    await mkdir(join(entry, ".kaipu"), { recursive: true });
    const media = join(entry, `${id}.${ext}`);
    const thumb = join(entry, ".kaipu", `${id}.jpg`);
    await writeFile(media, mediaKind === "screenshot" ? "png bytes" : "video bytes");
    if (options.thumbnail !== false) await writeFile(thumb, "thumb bytes");
    await writeFile(
      join(entry, "manifest.json"),
      JSON.stringify({
        version: 1,
        state: "trashed",
        kind: "trash",
        deviceId: "d-test",
        assetId: `asset-${id}`,
        originalId: id,
        originalPaths: [`${id}.${ext}`],
        trashedAt: 1,
        bytes: 1,
        title: id,
        mediaKind,
      }),
    );
    return { entry, media, thumb };
  }

  beforeEach(async () => {
    state.directory = await mkdtemp(join(tmpdir(), "kaipu-media-trash-"));
    state.evicted = null;
    state.streams = [];
    registerMediaProtocol();
  });
  afterEach(async () => {
    state.evicted = null;
    await rm(state.directory, { recursive: true, force: true });
  });

  it("serves a trashed video's thumbnail", async () => {
    await seedEntry("recording");
    const response = await get(mediaUrl("trash-thumb", entryId, { w: "ws-a" }));
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("thumb bytes");
  });

  it("serves a trashed screenshot's PNG when it has no thumbnail", async () => {
    await seedEntry("screenshot", { thumbnail: false });
    const response = await get(mediaUrl("trash-thumb", entryId, { w: "ws-a" }));
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("png bytes");
  });

  it("answers 400 to an id that is not a UUID, and 404 to another workspace", async () => {
    await seedEntry("recording");
    expect((await get(mediaUrl("trash-thumb", "not-a-uuid", { w: "ws-a" }))).status).toBe(400);
    expect((await get(mediaUrl("trash-thumb", entryId, { w: "ws-b" }))).status).toBe(404);
  });

  it("refuses a symlinked thumbnail and an evicted manifest or target", async () => {
    const { entry, thumb } = await seedEntry("recording");
    await rm(thumb);
    const elsewhere = await mkdtemp(join(tmpdir(), "kaipu-trash-elsewhere-"));
    try {
      await writeFile(join(elsewhere, "secret.jpg"), "secret");
      await symlink(join(elsewhere, "secret.jpg"), thumb);
      expect((await get(mediaUrl("trash-thumb", entryId, { w: "ws-a" }))).status).toBe(404);
    } finally {
      await rm(elsewhere, { recursive: true, force: true });
    }

    await rm(thumb);
    await writeFile(thumb, "thumb bytes");
    state.evicted = new Set([join(entry, "manifest.json")]);
    const evictedManifest = await get(mediaUrl("trash-thumb", entryId, { w: "ws-a" }));
    expect(evictedManifest.status).toBe(409);
    state.evicted = new Set([thumb]);
    const evictedThumb = await get(mediaUrl("trash-thumb", entryId, { w: "ws-a" }));
    expect(evictedThumb.status).toBe(409);
    expect(state.streams).toEqual([]);
  });
});

describe("kaipu-media://webcam/<id> (features/webcam)", () => {
  beforeEach(async () => {
    state.directory = await mkdtemp(join(tmpdir(), "kaipu-media-"));
    await mkdir(join(state.directory, ".kaipu"), { recursive: true });
    await writeFile(join(state.directory, ".kaipu", "Demo #1.webcam.mp4"), "0123456789");
    await writeFile(join(state.directory, "Demo #1.mp4"), "screen-bytes");
    registerMediaProtocol();
  });
  afterEach(async () => {
    await rm(state.directory, { recursive: true, force: true });
  });

  const webcamUrl = (id: string) => `kaipu-media://webcam/${encodeURIComponent(id)}`;
  const getRange = (url: string, range: string): Promise<Response> =>
    state.handler!(new Request(url, { headers: { range } }));

  it("serves the webcam file whole with Range support advertised", async () => {
    const response = await get(webcamUrl("Demo #1"));
    expect(response.status).toBe(200);
    expect(response.headers.get("accept-ranges")).toBe("bytes");
    expect(response.headers.get("content-type")).toBe("video/mp4");
    expect(await response.text()).toBe("0123456789");
  });

  it("answers a Range request with 206 and the requested bytes of the webcam file", async () => {
    const response = await getRange(webcamUrl("Demo #1"), "bytes=2-5");
    expect(response.status).toBe(206);
    expect(response.headers.get("content-range")).toBe("bytes 2-5/10");
    expect(await response.text()).toBe("2345");
  });

  it("is 404 when the take has no webcam file, and the screen route is unchanged", async () => {
    expect((await get(webcamUrl("other"))).status).toBe(404);
    expect(await (await get(mediaUrl("recording", "Demo #1"))).text()).toBe("screen-bytes");
  });

  it("refuses an unsafe id", async () => {
    expect((await get("kaipu-media://webcam/..%2Fsecret")).status).toBe(400);
    expect((await get("kaipu-media://webcam/a%5Cb")).status).toBe(400);
  });
});
