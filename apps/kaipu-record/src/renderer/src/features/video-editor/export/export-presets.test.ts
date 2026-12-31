import { describe, expect, it } from "vitest";
import {
  audioEncodingCandidates,
  defaultYoutubePreset,
  encodeFingerprint,
  EXPORT_PRESET_IDS,
  FIXED_AUDIO_BITRATE,
  type ExportSourceInfo,
  MB,
  PACKET_MARGIN,
  QUALITY_TIERS,
  even,
  fixedVideoBitrate,
  githubFit,
  isQualityTier,
  githubPlans,
  isExportFraming,
  KEY_FRAME_INTERVAL_SEC,
  isExportPresetId,
  isYoutubePreset,
  normalizeExportPresetId,
  packetCountsFor,
  reserveBytes,
  resolveExportTarget,
  sizeForShortSide,
  slideFrameCount,
  YOUTUBE_AUDIO_BITRATE,
  YOUTUBE_KEY_FRAME_INTERVAL_SEC,
  YOUTUBE_PRESET_IDS,
  YOUTUBE_VIDEO_BITRATES,
} from "./export-presets";

const src = (width: number, height: number, extra: Partial<ExportSourceInfo> = {}) => ({
  width,
  height,
  fps: 30,
  hasAudio: true,
  sampleRate: 48000,
  ...extra,
});

const SOURCES = {
  "16:9": src(1920, 1080),
  macbook: src(1662, 1080),
  "4:3": src(1440, 1080),
  ultrawide: src(5120, 1440),
  portrait: src(1080, 1920),
  small720: src(1280, 720),
};

describe("ids and guards", () => {
  it("lists every preset once and validates ids/framings", () => {
    expect(new Set(EXPORT_PRESET_IDS).size).toBe(EXPORT_PRESET_IDS.length);
    expect(isExportPresetId("vertical")).toBe(true);
    expect(isExportPresetId("tiktok")).toBe(false);
    expect(isExportFraming("fill")).toBe(true);
    expect(isExportFraming("stretch")).toBe(false);
  });

  it("puts the recommended Balanced first and Maximum last (the sheet's order)", () => {
    expect(EXPORT_PRESET_IDS[0]).toBe("balanced");
    expect(EXPORT_PRESET_IDS.at(-1)).toBe("maximum");
  });

  it('reads the legacy ids (older sidecars): "original" as Maximum, the Small-file rows as Light', () => {
    expect(isExportPresetId("original")).toBe(false);
    expect(isExportPresetId("small-10")).toBe(false);
    expect(normalizeExportPresetId("original")).toBe("maximum");
    expect(normalizeExportPresetId("small-10")).toBe("light");
    expect(normalizeExportPresetId("small-25")).toBe("light");
    expect(normalizeExportPresetId("square")).toBe("square");
    expect(normalizeExportPresetId("youtube-4k")).toBe("youtube-4k");
    expect(normalizeExportPresetId("tiktok")).toBeNull();
    expect(normalizeExportPresetId(undefined)).toBeNull();
  });

  it('reads the old 1920×1080 "youtube" export as YouTube 1440p, the row for its destination', () => {
    expect(isExportPresetId("youtube")).toBe(false);
    expect(normalizeExportPresetId("youtube")).toBe("youtube-1440");
  });

  it("lists the two YouTube canvases where the single YouTube row was, and guards them", () => {
    expect(EXPORT_PRESET_IDS).toEqual([
      "balanced",
      "light",
      "youtube-1440",
      "youtube-4k",
      "vertical",
      "square",
      "maximum",
    ]);
    expect(YOUTUBE_PRESET_IDS).toEqual(["youtube-1440", "youtube-4k"]);
    expect(isYoutubePreset("youtube-1440")).toBe(true);
    expect(isYoutubePreset("youtube-4k")).toBe(true);
    expect(isYoutubePreset("youtube")).toBe(false);
    expect(isYoutubePreset("vertical")).toBe(false);
    expect(isYoutubePreset(undefined)).toBe(false);
  });
});

describe("even", () => {
  it("rounds down to an even integer, never below 2", () => {
    expect(even(1662)).toBe(1662);
    expect(even(1081)).toBe(1080);
    expect(even(1080.9)).toBe(1080);
    expect(even(1)).toBe(2);
  });
});

describe("resolveExportTarget — dimensions per preset × source aspect", () => {
  for (const [name, source] of Object.entries(SOURCES)) {
    it(`${name}: Maximum keeps the native size at the 'high' bitrate`, () => {
      const t = resolveExportTarget("maximum", source, 60);
      expect([t.width, t.height]).toEqual([source.width, source.height]);
      expect(t.videoBitrate).toBe("high");
      expect(t.quantizer).toBeNull();
      expect(t.audioBitrate).toBe("high");
      expect(t.framing).toBe("identity");
      expect(t.fastStart).toBe("reserve");
      expect(t.estimateBytes).toBeNull();
    });

    it(`${name}: fixed presets always output the exact canvas (upscale included)`, () => {
      expect(pick(resolveExportTarget("youtube-1440", source, 60))).toEqual([2560, 1440]);
      expect(pick(resolveExportTarget("youtube-4k", source, 60))).toEqual([3840, 2160]);
      expect(pick(resolveExportTarget("vertical", source, 60))).toEqual([1080, 1920]);
      expect(pick(resolveExportTarget("square", source, 60))).toEqual([1080, 1080]);
    });

    it(`${name}: Light never upscales and keeps the source aspect with even sides`, () => {
      const t = resolveExportTarget("light", source, 30);
      expect(t.width % 2).toBe(0);
      expect(t.height % 2).toBe(0);
      expect(Math.min(t.width, t.height)).toBeLessThanOrEqual(
        Math.min(source.width, source.height),
      );
      expect(t.width / t.height).toBeCloseTo(source.width / source.height, 1);
    });
  }
});

const pick = (t: { width: number; height: number }) => [t.width, t.height];

describe("framing", () => {
  it("YouTube is always Fit with black padding, whatever is asked", () => {
    for (const id of YOUTUBE_PRESET_IDS) {
      const t = resolveExportTarget(id, SOURCES.macbook, 10, { framing: "fill" });
      expect(t.framing).toBe("fit");
      expect(t.padding).toBe("black");
    }
  });

  it("defaults: Vertical = Fill, Square = Fit, both with blurred padding", () => {
    expect(resolveExportTarget("vertical", SOURCES["16:9"], 10).framing).toBe("fill");
    expect(resolveExportTarget("square", SOURCES["16:9"], 10).framing).toBe("fit");
    expect(resolveExportTarget("vertical", SOURCES["16:9"], 10).padding).toBe("blur");
  });

  it("honours an explicit Fit/Fill on Vertical and Square", () => {
    expect(resolveExportTarget("vertical", SOURCES["16:9"], 10, { framing: "fit" }).framing).toBe(
      "fit",
    );
    expect(resolveExportTarget("square", SOURCES["16:9"], 10, { framing: "fill" }).framing).toBe(
      "fill",
    );
  });

  it("Balanced, Light and Maximum are identity (no framing)", () => {
    expect(resolveExportTarget("balanced", SOURCES["16:9"], 10).framing).toBe("identity");
    expect(resolveExportTarget("maximum", SOURCES["16:9"], 10).framing).toBe("identity");
    expect(resolveExportTarget("light", SOURCES["16:9"], 10).framing).toBe("identity");
  });
});

describe("Balanced (recommended default: 1080p · 30 fps base, 60 fps ramps · AVC q30, keyframe every 10 s)", () => {
  it("keeps a 1080p-or-smaller source at its own size (never upscales)", () => {
    expect(pick(resolveExportTarget("balanced", SOURCES.macbook, 60))).toEqual([1662, 1080]);
    expect(pick(resolveExportTarget("balanced", SOURCES["16:9"], 60))).toEqual([1920, 1080]);
    expect(pick(resolveExportTarget("balanced", SOURCES.small720, 60))).toEqual([1280, 720]);
  });

  it("caps a bigger source at 1080 on its short side, at the source aspect", () => {
    expect(pick(resolveExportTarget("balanced", src(3840, 2160), 60))).toEqual([1920, 1080]);
    expect(pick(resolveExportTarget("balanced", SOURCES.ultrawide, 60))).toEqual([3840, 1080]);
    expect(pick(resolveExportTarget("balanced", src(2160, 3840), 60))).toEqual([1080, 1920]);
  });

  it("encodes q30 at ≤ 30 fps with 60 fps ramps, 3.1 Mbps as the fallback, ~8.7 MB a minute with audio", () => {
    const t = resolveExportTarget("balanced", src(1920, 1080, { fps: 60 }), 60);
    expect(t.quantizer).toBe(30);
    expect(t.videoBitrate).toBe(3_100_000);
    expect(t.keyFrameInterval).toBe(KEY_FRAME_INTERVAL_SEC);
    expect(KEY_FRAME_INTERVAL_SEC).toBe(10);
    expect(t.audioBitrate).toBe(FIXED_AUDIO_BITRATE);
    expect(t.audioChannels).toBeNull();
    expect(t.maxFps).toBe(30);
    expect(t.rampFps).toBe(60);
    expect(t.fastStart).toBe("reserve");
    expect(t.estimateBytes! / MB).toBeGreaterThan(8.6);
    expect(t.estimateBytes! / MB).toBeLessThan(8.8);
  });

  it("scales the estimate and the fallback by pixel count", () => {
    const small = resolveExportTarget("balanced", SOURCES.small720, 60);
    const scale = (1280 * 720) / (1920 * 1080);
    expect(small.videoBitrate).toBe(Math.round(QUALITY_TIERS.balanced.fallbackBitrate * scale));
    const silent = resolveExportTarget("balanced", { ...SOURCES.small720, hasAudio: false }, 60);
    expect(silent.estimateBytes! - reserveBytes(silent.packetCounts)).toBeCloseTo(
      QUALITY_TIERS.balanced.videoBytesPerMinute * scale,
      -1,
    );
  });

  it("leaves the audio share out of the estimate for a silent export", () => {
    const withAudio = resolveExportTarget("balanced", SOURCES["16:9"], 60);
    const silent = resolveExportTarget("balanced", { ...SOURCES["16:9"], hasAudio: false }, 60);
    expect(withAudio.estimateBytes! - silent.estimateBytes!).toBeGreaterThan(
      (FIXED_AUDIO_BITRATE * 60) / 8 - 50_000,
    );
    expect(silent.packetCounts.audio).toBe(0);
  });
});

describe("export size budget", () => {
  const BYTES_PER_MINUTE = (id: "balanced" | "light") => QUALITY_TIERS[id].videoBytesPerMinute;

  it("a tier's video stays within 8 MB a minute at 1080p", () => {
    expect(BYTES_PER_MINUTE("balanced")).toBeLessThanOrEqual(8 * MB);
    expect(BYTES_PER_MINUTE("light")).toBeLessThan(BYTES_PER_MINUTE("balanced"));
  });

  it("a 10-minute 1080p Balanced export, audio and reservation included, fits GitHub's paid limit", () => {
    const t = resolveExportTarget("balanced", SOURCES["16:9"], 600);
    expect(githubFit(t.estimateBytes!)).toBe("fits");
  });

  it("the cap and the ramp rate are what the 8 MB figure was scaled for", () => {
    for (const id of ["balanced", "light"] as const) {
      expect(QUALITY_TIERS[id].maxFps).toBe(30);
      expect(QUALITY_TIERS[id].rampFps).toBe(60);
    }
  });

  it("only the tiers ramp: uncapped presets already keep every frame", () => {
    for (const id of EXPORT_PRESET_IDS) {
      if (isQualityTier(id)) continue;
      const t = resolveExportTarget(id, SOURCES["16:9"], 60);
      expect(t.maxFps).toBeNull();
      expect(t.rampFps).toBeNull();
    }
  });
});

describe("keyframes", () => {
  it("every preset puts a keyframe every 10 s, except YouTube (2 s, its upload guide)", () => {
    for (const id of EXPORT_PRESET_IDS) {
      const t = resolveExportTarget(id, SOURCES["16:9"], 60);
      expect(t.keyFrameInterval).toBe(isYoutubePreset(id) ? YOUTUBE_KEY_FRAME_INTERVAL_SEC : 10);
    }
    expect(YOUTUBE_KEY_FRAME_INTERVAL_SEC).toBe(2);
  });
});

describe("bitrates (FR5)", () => {
  it("8 Mbps ≤ 30 fps and 12 Mbps above for 1080p canvases, scaled by pixels for square", () => {
    expect(fixedVideoBitrate(1920, 1080, 30)).toBe(8_000_000);
    expect(fixedVideoBitrate(1920, 1080, 60)).toBe(12_000_000);
    expect(fixedVideoBitrate(1080, 1920, 30)).toBe(8_000_000);
    expect(fixedVideoBitrate(1080, 1080, 30)).toBe(4_500_000);
    expect(fixedVideoBitrate(1080, 1080, 60)).toBe(6_750_000);
  });

  it("Vertical and Square use 128 kbps AAC and keep the source cadence", () => {
    const t = resolveExportTarget("vertical", src(1920, 1080, { fps: 60 }), 10);
    expect(t.videoBitrate).toBe(12_000_000);
    expect(t.quantizer).toBeNull();
    expect(t.audioBitrate).toBe(128_000);
    expect(t.audioChannels).toBeNull();
    expect(t.maxFps).toBeNull();
  });
});

describe("YouTube 1440p and 4K (NIW2-564)", () => {
  // The recording that prompted the canvases: 1916×1048 at 48 fps.
  const recording = src(1916, 1048, { fps: 48 });

  it("upscales the 1916×1048 recording to 2560×1440 and to 3840×2160, Fit", () => {
    const qhd = resolveExportTarget("youtube-1440", recording, 60);
    const uhd = resolveExportTarget("youtube-4k", recording, 60);
    expect(pick(qhd)).toEqual([2560, 1440]);
    expect(pick(uhd)).toEqual([3840, 2160]);
    expect(qhd.framing).toBe("fit");
    expect(uhd.framing).toBe("fit");
  });

  it("targets the top of YouTube's SDR ranges per fps band", () => {
    expect(YOUTUBE_VIDEO_BITRATES).toEqual({
      "youtube-1440": { lowFps: 16_000_000, highFps: 24_000_000 },
      "youtube-4k": { lowFps: 45_000_000, highFps: 68_000_000 },
    });
    const at = (id: "youtube-1440" | "youtube-4k", fps: number) =>
      resolveExportTarget(id, src(1916, 1048, { fps }), 10).videoBitrate;
    expect(at("youtube-1440", 30)).toBe(16_000_000);
    expect(at("youtube-1440", 48)).toBe(24_000_000);
    expect(at("youtube-4k", 24)).toBe(45_000_000);
    expect(at("youtube-4k", 60)).toBe(68_000_000);
  });

  it("encodes by bitrate at the source cadence, 2 s keyframes, 384 kbps AAC, fast start", () => {
    for (const id of YOUTUBE_PRESET_IDS) {
      const t = resolveExportTarget(id, recording, 10);
      expect(t.quantizer).toBeNull();
      expect(t.maxFps).toBeNull();
      expect(t.keyFrameInterval).toBe(YOUTUBE_KEY_FRAME_INTERVAL_SEC);
      expect(t.audioBitrate).toBe(YOUTUBE_AUDIO_BITRATE);
      expect(YOUTUBE_AUDIO_BITRATE).toBe(384_000);
      expect(t.audioChannels).toBeNull();
      expect(t.fastStart).toBe("reserve");
    }
  });

  it("estimates (V + A) × D / 8 plus the moov reservation with the YouTube bitrates", () => {
    const qhd = resolveExportTarget("youtube-1440", recording, 120);
    expect(qhd.estimateBytes).toBe(
      Math.ceil(((24_000_000 + 384_000) * 120) / 8 + reserveBytes(qhd.packetCounts)),
    );
    const silent = resolveExportTarget("youtube-4k", { ...recording, hasAudio: false }, 120);
    expect(silent.estimateBytes).toBe(
      Math.ceil((68_000_000 * 120) / 8 + reserveBytes(silent.packetCounts)),
    );
  });
});

describe("defaultYoutubePreset", () => {
  it("picks 1440p unless fitting the source into 2560×1440 would shrink it", () => {
    expect(defaultYoutubePreset({ width: 1916, height: 1048 })).toBe("youtube-1440");
    expect(defaultYoutubePreset({ width: 1920, height: 1080 })).toBe("youtube-1440");
    expect(defaultYoutubePreset({ width: 2560, height: 1440 })).toBe("youtube-1440");
    expect(defaultYoutubePreset({ width: 3024, height: 1964 })).toBe("youtube-4k");
    expect(defaultYoutubePreset({ width: 3840, height: 2160 })).toBe("youtube-4k");
  });

  it("goes by height for a portrait source (a 1440-tall canvas would shrink it)", () => {
    expect(defaultYoutubePreset({ width: 1080, height: 1920 })).toBe("youtube-4k");
    expect(defaultYoutubePreset({ width: 810, height: 1440 })).toBe("youtube-1440");
  });
});

describe("size estimate (FR7)", () => {
  it("fixed presets: (V + A) × D / 8 plus the moov reservation", () => {
    const t = resolveExportTarget("square", SOURCES["16:9"], 120);
    const content = ((4_500_000 + 128_000) * 120) / 8;
    expect(t.estimateBytes).toBe(Math.ceil(content + reserveBytes(t.packetCounts)));
  });

  it("no-audio sources leave the audio share out of the estimate", () => {
    const withAudio = resolveExportTarget("square", SOURCES["16:9"], 60).estimateBytes!;
    const without = resolveExportTarget(
      "square",
      src(1920, 1080, { hasAudio: false }),
      60,
    ).estimateBytes!;
    expect(withAudio - without).toBeGreaterThanOrEqual((128_000 * 60) / 8);
  });
});

describe("Light (Balanced at q33)", () => {
  it("is Balanced's size, frame rate and audio at a higher quantizer", () => {
    const light = resolveExportTarget("light", src(2560, 1440, { fps: 60 }), 60);
    const balanced = resolveExportTarget("balanced", src(2560, 1440, { fps: 60 }), 60);
    expect(pick(light)).toEqual([1920, 1080]);
    expect(pick(light)).toEqual(pick(balanced));
    expect(light.quantizer).toBe(33);
    expect(light.videoBitrate).toBe(2_000_000);
    expect(light.maxFps).toBe(30);
    expect(light.rampFps).toBe(60);
    expect(light.keyFrameInterval).toBe(10);
    expect(light.audioBitrate).toBe(FIXED_AUDIO_BITRATE);
    expect(light.audioChannels).toBeNull();
    expect(light.estimateBytes!).toBeLessThan(balanced.estimateBytes!);
    expect(light.estimateBytes! / MB).toBeGreaterThan(7.0);
    expect(light.estimateBytes! / MB).toBeLessThan(7.2);
  });

  it("caps the short side at 1080, never upscales, at the source aspect", () => {
    expect(pick(resolveExportTarget("light", SOURCES.macbook, 60))).toEqual([1662, 1080]);
    expect(pick(resolveExportTarget("light", SOURCES.portrait, 60))).toEqual([1080, 1920]);
    expect(pick(resolveExportTarget("light", src(960, 540), 60))).toEqual([960, 540]);
  });

  it("the owner's 2:51 terminal recording: a bigger file, same quality — the tier is the floor", () => {
    const long = resolveExportTarget("light", src(2560, 1440), 171);
    expect(long.quantizer).toBe(33);
    expect(pick(long)).toEqual([1920, 1080]);
    expect(long.estimateBytes! / MB).toBeGreaterThan(16);
  });
});

describe("githubFit (100 MB, paid plans)", () => {
  it("fits up to 100 MB, decimal", () => {
    expect(githubFit(100 * MB)).toBe("fits");
    expect(githubFit(100 * MB + 1)).toBe("too-big");
  });

  it("fourteen minutes of Light fit; fifteen do not", () => {
    expect(githubFit(resolveExportTarget("light", src(2560, 1440), 14 * 60).estimateBytes!)).toBe(
      "fits",
    );
    expect(githubFit(resolveExportTarget("light", src(2560, 1440), 15 * 60).estimateBytes!)).toBe(
      "too-big",
    );
  });
});

describe("githubPlans (Free 10 MB, Pro / Team / Enterprise 100 MB)", () => {
  it("answers both plans, decimal", () => {
    expect(githubPlans(10 * MB)).toEqual({ free: true, paid: true });
    expect(githubPlans(10 * MB + 1)).toEqual({ free: false, paid: true });
    expect(githubPlans(100 * MB + 1)).toEqual({ free: false, paid: false });
  });
});

describe("encodeFingerprint", () => {
  it("adds the tiers' encode revision, so files made with older numbers never match", () => {
    expect(encodeFingerprint("whole", "light")).toBe("whole#q33-30fps-ramp60-kfi10");
    expect(encodeFingerprint("edit:abc", "balanced")).toBe("edit:abc#q30-30fps-ramp60-kfi10");
    // Unchanged encodes keep the bare fingerprint (their older files still match).
    expect(encodeFingerprint("whole", "vertical")).toBe("whole");
    expect(encodeFingerprint("whole", "maximum")).toBe("whole");
  });

  it("never matches a file encoded under the 24 fps revisions", () => {
    expect(encodeFingerprint("whole", "balanced")).not.toBe("whole#q30-24fps-kfi10");
    expect(encodeFingerprint("whole", "light")).not.toBe("whole#q33-24fps-kfi10");
  });

  it("revisions the YouTube canvases, so an old 1920×1080 file never passes for one", () => {
    expect(encodeFingerprint("whole", "youtube-1440")).toBe("whole#2560x1440-v1");
    expect(encodeFingerprint("edit:abc", "youtube-4k")).toBe("edit:abc#3840x2160-v1");
  });
});

describe("sizeForShortSide", () => {
  it("keeps the aspect with even sides", () => {
    expect(sizeForShortSide(1662, 1080, 720)).toEqual({ width: 1108, height: 720 });
    expect(sizeForShortSide(5120, 1440, 480)).toEqual({ width: 1706, height: 480 });
    expect(sizeForShortSide(1080, 1920, 540)).toEqual({ width: 540, height: 960 });
  });
});

describe("packetCountsFor (FR9 maximumPacketCount)", () => {
  it("video = ceil(D × fps × 1.33) + slide frames (+1), audio = ceil(D × sr / 1024 × 1.33) (+1)", () => {
    const c = packetCountsFor({
      durationSec: 10,
      fps: 60,
      maxFps: null,
      slideFrames: 90,
      hasAudio: true,
      sampleRate: 48000,
    });
    expect(c.video).toBe(Math.ceil(10 * 60 * PACKET_MARGIN) + 90 + 1);
    expect(c.audio).toBe(Math.ceil(((10 * 48000) / 1024) * PACKET_MARGIN) + 1);
  });

  it("never assumes less than 30 fps without a cap (VFR bursts), and honours a cap", () => {
    const base = { durationSec: 10, slideFrames: 0, hasAudio: false, sampleRate: 48000 };
    expect(packetCountsFor({ ...base, fps: 12, maxFps: null }).video).toBe(
      Math.ceil(10 * 30 * PACKET_MARGIN) + 1,
    );
    expect(packetCountsFor({ ...base, fps: 60, maxFps: 30 }).video).toBe(
      Math.ceil(10 * 30 * PACKET_MARGIN) + 1,
    );
    expect(packetCountsFor({ ...base, fps: 60, maxFps: 30 }).audio).toBe(0);
  });

  it("the reservation stays small (< 4% of a 2-minute Light export)", () => {
    const t = resolveExportTarget("light", SOURCES["16:9"], 120);
    expect(reserveBytes(t.packetCounts)).toBeLessThan(0.04 * t.estimateBytes!);
  });
});

describe("slideFrameCount", () => {
  it("sums round(duration × fps) over slide segments only", () => {
    expect(
      slideFrameCount(
        [
          { kind: "clip", duration: 10 },
          { kind: "slide", duration: 2 },
          { kind: "slide", duration: 0.5 },
        ],
        30,
      ),
    ).toBe(75);
  });
});

describe("audioEncodingCandidates", () => {
  it("tries mono 64 kbps first for Light, then keeps the source channels", () => {
    expect(audioEncodingCandidates({ audioBitrate: 64_000, audioChannels: 1 }, 2)).toEqual([
      { numberOfChannels: 1, bitrate: 64_000 },
      { numberOfChannels: 2, bitrate: 64_000 },
      { numberOfChannels: 2, bitrate: 96_000 },
      { numberOfChannels: 2, bitrate: 128_000 },
    ]);
  });

  it("keeps a single config when the preset keeps the source layout", () => {
    expect(audioEncodingCandidates({ audioBitrate: 128_000, audioChannels: null }, 2)).toEqual([
      { numberOfChannels: 2, bitrate: 128_000 },
    ]);
  });

  it("steps YouTube's 384 kbps down to 256, 192 and 128 kbps at the source layout", () => {
    expect(
      audioEncodingCandidates({ audioBitrate: YOUTUBE_AUDIO_BITRATE, audioChannels: null }, 2),
    ).toEqual([
      { numberOfChannels: 2, bitrate: 384_000 },
      { numberOfChannels: 2, bitrate: 256_000 },
      { numberOfChannels: 2, bitrate: 192_000 },
      { numberOfChannels: 2, bitrate: 128_000 },
    ]);
    const target = resolveExportTarget("youtube-4k", src(1916, 1048), 10);
    expect(audioEncodingCandidates(target, 1).map((c) => c.numberOfChannels)).toEqual([1, 1, 1, 1]);
  });

  it("drops duplicates when the source is already mono", () => {
    expect(audioEncodingCandidates({ audioBitrate: 64_000, audioChannels: 1 }, 1)).toEqual([
      { numberOfChannels: 1, bitrate: 64_000 },
      { numberOfChannels: 1, bitrate: 96_000 },
      { numberOfChannels: 1, bitrate: 128_000 },
    ]);
  });
});
