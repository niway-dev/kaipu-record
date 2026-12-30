import { describe, expect, it } from "vitest";
import { MAX_SCREENSHOT_BYTES, MAX_VIDEO_BYTES } from "../constants/cloud-limits";
import {
  accountPrefixes,
  assetCursorSchema,
  decodeAssetCursor,
  encodeAssetCursor,
  buildRevisionStorageKey,
  buildThumbnailStorageKey,
  computeMissingBytes,
  createUploadIntentSchema,
  isSupportedContentType,
  isValidUploadSize,
  storageUsageSchema,
  downloadFileName,
  toAssetSummary,
  type CloudAsset,
  type CloudRevision,
} from "./cloud-asset";

const SHA = "47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU="; // base64 sha256 of ""
const UUID = "3fa85f64-5717-4562-b3fc-2c963f66afa6";

describe("createUploadIntentSchema", () => {
  const valid = {
    assetId: UUID,
    intentKey: "9b2c1f3e-1111-4222-8333-444455556666",
    kind: "recording" as const,
    title: "Demo",
    contentType: "video/mp4",
    sizeBytes: 1000,
    contentSha256: SHA,
    durationSeconds: 12,
    thumbnail: { sizeBytes: 2000, contentSha256: SHA },
  };

  it("accepts a well-formed intent and defaults optional fields", () => {
    const parsed = createUploadIntentSchema.parse({ ...valid, thumbnail: undefined });
    expect(parsed.durationSeconds).toBe(12);
    expect(parsed.derivedFromAssetId).toBeNull();
    expect(parsed.thumbnail).toBeNull();
  });

  it("rejects non-uuid ids, empty hashes and non-positive sizes", () => {
    expect(() => createUploadIntentSchema.parse({ ...valid, assetId: "x" })).toThrow();
    expect(() => createUploadIntentSchema.parse({ ...valid, contentSha256: "" })).toThrow();
    expect(() => createUploadIntentSchema.parse({ ...valid, sizeBytes: 0 })).toThrow();
  });
});

describe("pure rules", () => {
  it("allows only product-supported content types per kind", () => {
    expect(isSupportedContentType("recording", "video/mp4")).toBe(true);
    expect(isSupportedContentType("recording", "video/webm")).toBe(true);
    expect(isSupportedContentType("recording", "image/png")).toBe(false);
    expect(isSupportedContentType("screenshot", "image/png")).toBe(true);
    expect(isSupportedContentType("screenshot", "application/octet-stream")).toBe(false);
    expect(isSupportedContentType("recording", "video/mp4; codecs=avc1")).toBe(true);
  });

  it("validates size against the per-kind cap", () => {
    expect(isValidUploadSize("recording", MAX_VIDEO_BYTES)).toBe(true);
    expect(isValidUploadSize("recording", MAX_VIDEO_BYTES + 1)).toBe(false);
    expect(isValidUploadSize("screenshot", MAX_SCREENSHOT_BYTES + 1)).toBe(false);
    expect(isValidUploadSize("screenshot", 0)).toBe(false);
  });

  it("computes the missing bytes from committed occupation (used + reserved)", () => {
    expect(
      computeMissingBytes({ capacityBytes: 1000, usedBytes: 800, reservedBytes: 0 }, 550),
    ).toBe(350);
    expect(
      computeMissingBytes({ capacityBytes: 1000, usedBytes: 800, reservedBytes: 150 }, 50),
    ).toBe(0);
    expect(
      computeMissingBytes({ capacityBytes: 1000, usedBytes: 800, reservedBytes: 150 }, 51),
    ).toBe(1);
  });

  it("misses nothing on a server with no cap", () => {
    expect(
      computeMissingBytes({ capacityBytes: null, usedBytes: 800, reservedBytes: 150 }, 550),
    ).toBe(0);
  });

  it("lays out keys as <prefix>/<userId>/<assetId>/<revisionId>.<ext>", () => {
    expect(
      buildRevisionStorageKey({
        userId: "u1",
        assetId: "a1",
        revisionId: "r1",
        kind: "recording",
        contentType: "video/mp4",
      }),
    ).toBe("videos/u1/a1/r1.mp4");
    expect(
      buildRevisionStorageKey({
        userId: "u1",
        assetId: "a1",
        revisionId: "r1",
        kind: "screenshot",
        contentType: "image/png",
      }),
    ).toBe("img/u1/a1/r1.png");
    expect(
      buildThumbnailStorageKey({
        userId: "u1",
        assetId: "a1",
        revisionId: "r1",
        kind: "recording",
      }),
    ).toBe("videos/u1/a1/r1.thumb.jpg");
    expect(accountPrefixes("u1")).toEqual(["videos/u1/", "img/u1/"]);
  });

  it("summarises an asset with its current ready revision, hiding storage keys", () => {
    const asset: CloudAsset = {
      assetId: "a1",
      userId: "u1",
      kind: "recording",
      title: "Demo",
      currentRevisionId: "r1",
      durationSeconds: 12,
      derivedFromAssetId: null,
      autoUploadExcluded: false,
      createdAt: new Date(1),
      updatedAt: new Date(2),
      deletedAt: null,
    };
    const revision: CloudRevision = {
      revisionId: "r1",
      assetId: "a1",
      userId: "u1",
      intentKey: "k1",
      status: "ready",
      storageKey: "videos/u1/a1/r1.mp4",
      thumbnailKey: "videos/u1/a1/r1.thumb.jpg",
      contentType: "video/mp4",
      sizeBytes: 1000,
      thumbnailBytes: 200,
      contentSha256: SHA,
      reservedBytes: 1200,
      ticketExpiresAt: new Date(3),
      verifiedAt: new Date(4),
      createdAt: new Date(1),
      updatedAt: new Date(4),
    };
    const summary = toAssetSummary(asset, revision);
    expect(summary).toMatchObject({
      assetId: "a1",
      currentRevisionId: "r1",
      sizeBytes: 1000,
      hasThumbnail: true,
    });
    expect(JSON.stringify(summary)).not.toContain("videos/u1");
    expect(toAssetSummary({ ...asset, currentRevisionId: null }, null)).toMatchObject({
      currentRevisionId: null,
      sizeBytes: null,
      contentSha256: null,
      hasThumbnail: false,
    });
  });
});

describe("storageUsageSchema", () => {
  const capped = {
    capacityBytes: 1000,
    usedBytes: 400,
    reservedBytes: 100,
    availableBytes: 500,
    pendingUploads: 0,
    uploadsEnabled: true,
    cloudUploads: true,
  };

  it("accepts a null capacity: the server has no cap", () => {
    const uncapped = { ...capped, capacityBytes: null, availableBytes: null };
    expect(storageUsageSchema.parse(uncapped)).toEqual(uncapped);
  });

  it("accepts a cap of zero as a number", () => {
    const zero = { ...capped, capacityBytes: 0, availableBytes: 0 };
    expect(storageUsageSchema.parse(zero)).toEqual(zero);
  });

  it("rejects a missing capacity field: missing is not the same as no cap", () => {
    const { capacityBytes: _capacity, ...noCapacity } = capped;
    const { availableBytes: _available, ...noAvailable } = capped;
    expect(storageUsageSchema.safeParse(noCapacity).success).toBe(false);
    expect(storageUsageSchema.safeParse(noAvailable).success).toBe(false);
  });

  it("rejects one null without the other: no cap is both or neither", () => {
    expect(storageUsageSchema.safeParse({ ...capped, capacityBytes: null }).success).toBe(false);
    expect(storageUsageSchema.safeParse({ ...capped, availableBytes: null }).success).toBe(false);
  });
});

describe("asset cursor", () => {
  // Raw base64url of arbitrary text: what a client could craft by hand.
  const encode = (raw: string) =>
    btoa(raw).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const id = "0b6f8d3e-5c1a-4d7e-9a2b-3c4d5e6f7a8b";
  const createdAt = new Date("2026-10-12T08:00:00.123Z");

  it("round-trips through the shared encoder, and the schema accepts what the encoder produces", () => {
    const cursor = encodeAssetCursor(createdAt, id);
    expect(decodeAssetCursor(cursor)).toEqual({ createdAt, assetId: id });
    expect(assetCursorSchema.safeParse(cursor).success).toBe(true);
  });

  it("produces the same string the repository issued before the move (Buffer base64url)", () => {
    // Cursors handed out by an older deploy must still decode after this one.
    const legacy = Buffer.from(`${createdAt.getTime()}:${id}`).toString("base64url");
    expect(encodeAssetCursor(createdAt, id)).toBe(legacy);
  });

  it("rejects malformed, out-of-range and non-uuid cursors in both the schema and the decoder", () => {
    for (const bad of [
      "not a cursor!",
      encode("garbage"),
      encode(`abc:${id}`),
      encode(`99999999999999999999:${id}`),
      encode("1760000000000:not-a-uuid"),
      encode(`1760000000000:${id}' or 1=1 --`),
      "A".repeat(300),
    ]) {
      expect(assetCursorSchema.safeParse(bad).success, bad).toBe(false);
      expect(decodeAssetCursor(bad), bad).toBeNull();
    }
  });
});

describe("downloadFileName", () => {
  it("adds the extension of the content type", () => {
    expect(downloadFileName("Demo day", "video/mp4")).toBe("Demo day.mp4");
    expect(downloadFileName("Shot", "image/jpeg")).toBe("Shot.jpg");
  });

  it("does not repeat an extension the title already has", () => {
    expect(downloadFileName("demo.MP4", "video/mp4")).toBe("demo.MP4");
  });

  it("removes what a file system refuses", () => {
    expect(downloadFileName('a/b\\c:d*e?f"g<h>i|j\n', "video/webm")).toBe(
      "a-b-c-d-e-f-g-h-i-j-.webm",
    );
  });

  it("cuts a long title by character, and names an empty one", () => {
    expect(downloadFileName("🎬".repeat(300), "video/mp4")).toBe(`${"🎬".repeat(100)}.mp4`);
    expect(downloadFileName("   ", "video/mp4")).toBe("kaipu.mp4");
  });
});
