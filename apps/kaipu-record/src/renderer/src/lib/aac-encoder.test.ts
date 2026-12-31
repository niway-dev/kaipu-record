import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  canEncodeAudio: vi.fn<(codec: string) => Promise<boolean>>(),
  registerAacEncoder: vi.fn(),
}));
vi.mock("mediabunny", () => ({ canEncodeAudio: mocks.canEncodeAudio }));
vi.mock("@mediabunny/aac-encoder", () => ({ registerAacEncoder: mocks.registerAacEncoder }));

async function freshEnsure() {
  vi.resetModules();
  return (await import("./aac-encoder")).ensureAacEncoder;
}

describe("ensureAacEncoder", () => {
  beforeEach(() => {
    mocks.canEncodeAudio.mockReset();
    mocks.registerAacEncoder.mockReset();
    vi.spyOn(console, "info").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  it("leaves a working platform encoder alone", async () => {
    mocks.canEncodeAudio.mockResolvedValue(true);
    const ensure = await freshEnsure();
    await expect(ensure()).resolves.toBe("platform");
    expect(mocks.registerAacEncoder).not.toHaveBeenCalled();
  });

  it("registers the software encoder once when the platform has none", async () => {
    mocks.canEncodeAudio.mockResolvedValue(false);
    const ensure = await freshEnsure();
    await Promise.all([ensure(), ensure()]);
    await expect(ensure()).resolves.toBe("software");
    expect(mocks.canEncodeAudio).toHaveBeenCalledExactlyOnceWith("aac");
    expect(mocks.registerAacEncoder).toHaveBeenCalledOnce();
  });

  it("does not reject when the software encoder fails, and tries again next time", async () => {
    mocks.canEncodeAudio.mockResolvedValue(false);
    mocks.registerAacEncoder.mockImplementationOnce(() => {
      throw new Error("could not load");
    });
    const ensure = await freshEnsure();
    await expect(ensure()).resolves.toBe("platform");
    await expect(ensure()).resolves.toBe("software");
    expect(mocks.registerAacEncoder).toHaveBeenCalledTimes(2);
  });
});

describe("holdAudioWhileEncoderStarts", () => {
  it("holds 3 s of audio before mediabunny's 8-sample limit drops any", async () => {
    const { MediaStreamAudioTrackSource } =
      await vi.importActual<typeof import("mediabunny")>("mediabunny");
    vi.stubGlobal("MediaStreamTrack", class {});
    const track = Object.assign(new MediaStreamTrack(), { kind: "audio" });
    const source = new MediaStreamAudioTrackSource(track as MediaStreamAudioTrack, {
      codec: "aac",
      bitrate: 128_000,
    });
    const encoder = (
      source as unknown as {
        _encoder: { getQueueSize(): number; addMutex: { pending: number } };
      }
    )._encoder;
    const { holdAudioWhileEncoderStarts } = await import("./aac-encoder");
    holdAudioWhileEncoderStarts(source);

    Object.defineProperty(encoder.addMutex, "pending", { value: 299, configurable: true });
    expect(encoder.getQueueSize()).toBeLessThan(8);
    Object.defineProperty(encoder.addMutex, "pending", { value: 300 });
    expect(encoder.getQueueSize()).toBe(8);
    vi.unstubAllGlobals();
  });
});

// jsdom does not enforce CSP, so this pins the policy text.
describe("the renderer CSP lets the software AAC encoder run", () => {
  const html = readFileSync(resolve(process.cwd(), "src/renderer/index.html"), "utf8");
  const policy = /http-equiv="Content-Security-Policy"\s+content="([^"]+)"/.exec(html)?.[1] ?? "";
  const sources = (name: string) =>
    policy
      .split(";")
      .map((part) => part.trim().split(/\s+/))
      .find(([directive]) => directive === name)
      ?.slice(1);

  it("allows blob: workers, and WASM without allowing eval or blob: scripts", () => {
    expect(sources("worker-src")).toEqual(["'self'", "blob:"]);
    expect(sources("script-src")).toEqual(["'self'", "'wasm-unsafe-eval'"]);
  });
});
