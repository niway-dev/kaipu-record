import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cancelUpload,
  confirmUpload,
  createUploadIntent,
  deleteCloudCopy,
  downloadUrl,
  getCloudAsset,
  type CloudAssetsError,
} from "./cloud-assets-client";

const config = { serverUrl: "http://localhost:3000" };
const ASSET_ID = "11111111-1111-4111-8111-111111111111";
const REVISION_ID = "rev-1";
const INTENT_KEY = "22222222-2222-4222-8222-222222222222";

const summary = {
  assetId: ASSET_ID,
  kind: "recording",
  title: "Demo",
  currentRevisionId: REVISION_ID,
  contentType: "video/mp4",
  sizeBytes: 10,
  contentSha256: "47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=",
  durationSeconds: 3,
  hasThumbnail: true,
  derivedFromAssetId: null,
  autoUploadExcluded: false,
  createdAt: "2026-09-10T00:00:00.000Z",
  updatedAt: "2026-09-10T00:00:00.000Z",
};

function ok(data: unknown, status = 200): Response {
  return new Response(JSON.stringify({ data, error: null }), { status });
}

function orpcError(status: number, body: Record<string, unknown>): Response {
  return new Response(
    JSON.stringify({ defined: true, code: "ERR", status, message: "", ...body }),
    { status },
  );
}

const intentBody = (status: "reserved" | "ready" = "reserved") => ({
  asset: summary,
  revisionId: REVISION_ID,
  status,
  ticket:
    status === "ready"
      ? null
      : {
          url: "https://r2.example/upload?signature=secret",
          headers: {
            "content-type": "video/mp4",
            "content-length": "10",
            "if-none-match": "*",
            "x-amz-checksum-sha256": "sha",
          },
          expiresAt: "2026-09-10T00:05:00.000Z",
          thumbnail: {
            url: "https://r2.example/thumb?signature=secret",
            headers: { "content-type": "image/jpeg", "content-length": "5" },
          },
        },
});

const input = {
  assetId: ASSET_ID,
  intentKey: INTENT_KEY,
  kind: "recording" as const,
  title: "Demo",
  contentType: "video/mp4",
  sizeBytes: 10,
  contentSha256: "47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=",
  durationSeconds: 3,
  derivedFromAssetId: null,
  thumbnail: { sizeBytes: 5, contentSha256: "thumb-sha" },
};

describe("cloud-assets-client", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("creates an upload intent with bearer auth and parses the ticket", async () => {
    const fetchMock = vi.fn().mockResolvedValue(ok(intentBody(), 201));
    vi.stubGlobal("fetch", fetchMock);
    const result = await createUploadIntent(config, "tok", input);
    expect(result).toMatchObject({
      revisionId: REVISION_ID,
      status: "reserved",
      ticket: {
        url: "https://r2.example/upload?signature=secret",
        headers: {
          "content-type": "video/mp4",
          "content-length": "10",
          "if-none-match": "*",
          "x-amz-checksum-sha256": "sha",
        },
        expiresAt: Date.parse("2026-09-10T00:05:00.000Z"),
        thumbnail: {
          url: "https://r2.example/thumb?signature=secret",
          headers: { "content-type": "image/jpeg", "content-length": "5" },
        },
      },
    });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe("http://localhost:3000/api/v1/assets/upload-intents");
    expect((init as RequestInit).method).toBe("POST");
    expect((init as RequestInit).headers).toMatchObject({
      Authorization: "Bearer tok",
      "Content-Type": "application/json",
    });
    expect(JSON.parse(String((init as RequestInit).body))).toEqual(input);
  });

  it("treats a ready intent as success with no ticket (two Macs uploading the same item)", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(ok(intentBody("ready"), 201)));
    await expect(createUploadIntent(config, "tok", input)).resolves.toMatchObject({
      status: "ready",
      ticket: null,
    });
  });

  it("confirms, cancels and requests a download URL on the contract paths", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(ok(summary))
      .mockResolvedValueOnce(ok({ released: true }))
      .mockResolvedValueOnce(
        ok({
          asset: summary,
          downloadUrl: "https://r2.example/download?signature=secret",
          expiresAt: "2026-09-10T00:10:00.000Z",
        }),
      );
    vi.stubGlobal("fetch", fetchMock);

    await expect(confirmUpload(config, "tok", ASSET_ID, REVISION_ID)).resolves.toMatchObject({
      assetId: ASSET_ID,
    });
    await expect(cancelUpload(config, "tok", ASSET_ID, REVISION_ID)).resolves.toEqual({
      released: true,
    });
    await expect(downloadUrl(config, "tok", ASSET_ID)).resolves.toMatchObject({
      downloadUrl: "https://r2.example/download?signature=secret",
      expiresAt: Date.parse("2026-09-10T00:10:00.000Z"),
    });

    const calls = fetchMock.mock.calls as Array<[string, RequestInit]>;
    expect(calls.map(([url, init]) => [init.method, String(url)])).toEqual([
      ["POST", `http://localhost:3000/api/v1/assets/${ASSET_ID}/revisions/${REVISION_ID}/confirm`],
      ["POST", `http://localhost:3000/api/v1/assets/${ASSET_ID}/revisions/${REVISION_ID}/cancel`],
      ["GET", `http://localhost:3000/api/v1/assets/${ASSET_ID}/download-url`],
    ]);
    for (const [, init] of calls) {
      expect(init.headers).toMatchObject({ Authorization: "Bearer tok" });
    }
  });

  it("deletes a cloud copy and distinguishes 404 from 403", async () => {
    const fetchMock = vi.fn().mockResolvedValue(ok({ deleted: true }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(deleteCloudCopy(config, "tok", ASSET_ID)).resolves.toEqual({ deleted: true });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe(`http://localhost:3000/api/v1/assets/${ASSET_ID}/cloud`);
    expect((init as RequestInit).method).toBe("DELETE");

    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("", { status: 404 })));
    await expect(deleteCloudCopy(config, "tok", ASSET_ID)).rejects.toEqual({
      kind: "not-available",
    });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("", { status: 403 })));
    await expect(deleteCloudCopy(config, "tok", ASSET_ID)).rejects.toEqual({
      kind: "forbidden",
    });
  });

  it("maps every HTTP failure to its typed kind", async () => {
    const cases: Array<[Response, CloudAssetsError]> = [
      [new Response("", { status: 401 }), { kind: "unauthorized" }],
      [new Response("", { status: 404 }), { kind: "not-available" }],
      [new Response("", { status: 403 }), { kind: "not-available" }],
      [
        orpcError(413, { data: { kind: "quota-exceeded", missingBytes: 350 } }),
        { kind: "quota-exceeded", missingBytes: 350 },
      ],
      [
        orpcError(413, { data: { kind: "file-too-large", limitBytes: 1000 } }),
        { kind: "file-too-large", limitBytes: 1000 },
      ],
      [orpcError(503, {}), { kind: "uploads-paused" }],
      [orpcError(429, {}), { kind: "too-many-pending" }],
      [
        orpcError(409, { data: { kind: "verification-failed", reason: "missing" } }),
        { kind: "conflict", reason: "missing" },
      ],
      [
        orpcError(409, { code: "CONFLICT", data: { kind: "intent-expired" } }),
        { kind: "intent-expired" },
      ],
      [
        orpcError(409, { code: "CONFLICT", data: { kind: "asset-conflict" } }),
        { kind: "conflict", reason: "asset-conflict" },
      ],
      [
        orpcError(400, { code: "BAD_REQUEST", data: { kind: "unsupported-type" } }),
        { kind: "unsupported-type" },
      ],
      [
        orpcError(500, { message: "The upload intent expired; start a new one" }),
        { kind: "network" },
      ],
      [orpcError(500, { message: "boom" }), { kind: "network" }],
    ];
    for (const [response, expected] of cases) {
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response));
      await expect(createUploadIntent(config, "tok", input)).rejects.toEqual(expected);
    }
  });

  it("maps a fetch network failure to network and never leaks secrets in the error", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("fetch failed")));
    const error = await createUploadIntent(config, "tok", input).catch((e: unknown) => e);
    expect(error).toEqual({ kind: "network" });
    expect(JSON.stringify(error)).not.toContain("tok");
  });

  it("rejects malformed success bodies instead of returning empty data", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          ok({ asset: summary, revisionId: REVISION_ID, status: "reserved", ticket: null }),
        ),
    );
    await expect(createUploadIntent(config, "tok", input)).rejects.toThrow(/no ticket/);
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          new Response(JSON.stringify({ data: null, error: { message: "nope" } }), { status: 200 }),
        ),
    );
    await expect(confirmUpload(config, "tok", ASSET_ID, REVISION_ID)).rejects.toEqual({
      kind: "network",
    });
  });
  it("reads the current revision of one asset and returns null when it is gone", async () => {
    const fetchMock = vi.fn().mockResolvedValue(ok(summary));
    vi.stubGlobal("fetch", fetchMock);
    await expect(getCloudAsset(config, "tok", ASSET_ID)).resolves.toMatchObject({
      assetId: ASSET_ID,
      currentRevisionId: REVISION_ID,
    });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe(`http://localhost:3000/api/v1/assets/${ASSET_ID}`);
    expect((init as RequestInit).method).toBe("GET");
    expect((init as RequestInit).headers).toMatchObject({ Authorization: "Bearer tok" });

    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(orpcError(404, {})));
    await expect(getCloudAsset(config, "tok", ASSET_ID)).resolves.toBeNull();
  });
});
