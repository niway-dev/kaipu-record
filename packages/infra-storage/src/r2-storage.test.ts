import { afterEach, describe, expect, it, vi } from "vitest";

import { createR2Storage } from "./r2-storage";

const storage = createR2Storage({
  accountId: "acct123",
  accessKeyId: "AKIAEXAMPLE",
  secretAccessKey: "secretEXAMPLE",
  bucket: "kaipu-recordings",
});

describe("createR2Storage presigning", () => {
  it("presigns a PUT to the account endpoint, bucket and key", async () => {
    const url = await storage.createUploadUrl("recordings/u1/r1.webm");
    const parsed = new URL(url);

    expect(parsed.host).toBe("acct123.r2.cloudflarestorage.com");
    expect(parsed.pathname).toBe("/kaipu-recordings/recordings/u1/r1.webm");
    // SigV4 query auth markers.
    expect(parsed.searchParams.get("X-Amz-Signature")).toBeTruthy();
    expect(parsed.searchParams.get("X-Amz-Credential")).toContain("/auto/s3/aws4_request");
    expect(parsed.searchParams.get("X-Amz-Expires")).toBe("900");
  });

  it("honors a custom expiry", async () => {
    const url = await storage.createDownloadUrl("recordings/u1/r1.webm", {
      expiresInSeconds: 60,
    });
    expect(new URL(url).searchParams.get("X-Amz-Expires")).toBe("60");
  });

  it("signs a download that is saved under the given name", async () => {
    const url = await storage.createDownloadUrl("videos/u1/a1/r1.mp4", {
      downloadFilename: "Ana's demo (final).mp4",
    });
    const parsed = new URL(url);

    expect(parsed.searchParams.get("response-content-disposition")).toBe(
      "attachment;filename*=UTF-8''Ana%27s%20demo%20%28final%29.mp4",
    );
    // A space in the query would be signed as `%20` and sent as `+`.
    expect(parsed.search).not.toContain("+");
    expect(parsed.searchParams.get("X-Amz-Signature")).toBeTruthy();
  });

  it("covers the download name with the signature", async () => {
    // Same second for all three, so only the name differs.
    vi.useFakeTimers({ now: new Date("2026-10-11T12:00:00Z"), toFake: ["Date"] });
    try {
      const signature = async (downloadFilename?: string) => {
        const url = await storage.createDownloadUrl("videos/u1/a1/r1.mp4", { downloadFilename });
        return new URL(url).searchParams.get("X-Amz-Signature");
      };
      const signatures = [
        await signature("one.mp4"),
        await signature("two.mp4"),
        await signature(),
      ];
      expect(new Set(signatures).size).toBe(3);
      expect(await signature("one.mp4")).toBe(signatures[0]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("signs a name with half a surrogate pair instead of failing", async () => {
    const url = await storage.createDownloadUrl("videos/u1/a1/r1.mp4", {
      downloadFilename: "cut \ud83d off.mp4",
    });
    expect(new URL(url).searchParams.get("response-content-disposition")).toBe(
      "attachment;filename*=UTF-8''cut%20%EF%BF%BD%20off.mp4",
    );
  });

  it("asks for no disposition when no name is given", async () => {
    const url = await storage.createDownloadUrl("videos/u1/a1/r1.mp4");
    expect(new URL(url).searchParams.has("response-content-disposition")).toBe(false);
  });

  it("produces different signatures for PUT vs GET on the same key", async () => {
    const put = await storage.createUploadUrl("recordings/u1/r1.webm");
    const get = await storage.createDownloadUrl("recordings/u1/r1.webm");
    expect(new URL(put).searchParams.get("X-Amz-Signature")).not.toBe(
      new URL(get).searchParams.get("X-Amz-Signature"),
    );
  });

  it("binds the PUT to the given content type", async () => {
    const url = await storage.createUploadUrl("recordings/u1/r1.webm", {
      contentType: "video/webm",
    });
    const parsed = new URL(url);

    // "content-type" is only a signable header when explicitly bound.
    expect(parsed.searchParams.get("X-Amz-SignedHeaders")).toContain("content-type");
  });

  it("does not sign content-type when none is given", async () => {
    const url = await storage.createUploadUrl("recordings/u1/r1.webm");
    const parsed = new URL(url);

    expect(parsed.searchParams.get("X-Amz-SignedHeaders")).not.toContain("content-type");
  });
});

describe("createR2Storage.objectExists", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("returns true on a 200/HEAD-ok response", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 200 })));
    await expect(storage.objectExists("recordings/u1/r1.webm")).resolves.toBe(true);
  });

  it("returns false on a 404", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 404 })));
    await expect(storage.objectExists("recordings/u1/r1.webm")).resolves.toBe(false);
  });

  it("throws on an unexpected error status", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(null, { status: 500, statusText: "Boom" })),
    );
    // aws4fetch's AwsClient retries 5xx responses with `Math.random() * backoff`
    // sleeps before giving up — pin the random factor to 0 so those sleeps
    // resolve immediately instead of the test waiting through them for real.
    const randomSpy = vi.spyOn(Math, "random").mockReturnValue(0);
    try {
      await expect(storage.objectExists("recordings/u1/r1.webm")).rejects.toThrow(/500/);
    } finally {
      randomSpy.mockRestore();
    }
  });
});

describe("createR2Storage.createUploadTicket", () => {
  it("signs content-length, content-type, if-none-match and the sha256 checksum", async () => {
    const ticket = await storage.createUploadTicket("videos/u1/a1/r1.mp4", {
      contentType: "video/mp4",
      contentLength: 1234,
      checksumSha256: "47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=",
      expiresInSeconds: 900,
    });
    const parsed = new URL(ticket.url);
    const signed = parsed.searchParams.get("X-Amz-SignedHeaders") ?? "";
    for (const h of ["content-length", "content-type", "if-none-match", "x-amz-checksum-sha256"]) {
      expect(signed).toContain(h);
    }
    expect(ticket.headers).toEqual({
      "content-type": "video/mp4",
      "content-length": "1234",
      "if-none-match": "*",
      "x-amz-checksum-sha256": "47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=",
    });
    expect(parsed.searchParams.get("X-Amz-Expires")).toBe("900");
    expect(ticket.expiresAt.getTime()).toBeGreaterThan(Date.now() + 800_000);
  });
});

describe("createR2Storage.headObject", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("parses size, type, etag and checksum from a HEAD response", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(null, {
          status: 200,
          headers: {
            "content-length": "1234",
            "content-type": "video/mp4",
            etag: '"abc"',
            "x-amz-checksum-sha256": "47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=",
          },
        }),
      ),
    );
    await expect(storage.headObject("videos/u1/a1/r1.mp4")).resolves.toEqual({
      sizeBytes: 1234,
      contentType: "video/mp4",
      etag: '"abc"',
      checksumSha256: "47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=",
    });
    // The checksum is only returned when the request asks for it.
    // `AwsClient.fetch` signs the request into a single `Request` object before
    // calling global `fetch(request)` — there is no separate `init` argument.
    const request = vi.mocked(fetch).mock.calls[0]?.[0] as Request;
    expect(request.headers.get("x-amz-checksum-mode")).toBe("ENABLED");
  });

  it("returns null on 404", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 404 })));
    await expect(storage.headObject("k")).resolves.toBeNull();
  });
});

describe("createR2Storage.listObjectKeys", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("parses ListObjectsV2 keys and the continuation token", async () => {
    const xml = `<?xml version="1.0"?><ListBucketResult><IsTruncated>true</IsTruncated>
      <NextContinuationToken>tok&amp;1</NextContinuationToken>
      <Contents><Key>videos/u1/a1/r1.mp4</Key></Contents><Contents><Key>videos/u1/a1/r1.thumb.jpg</Key></Contents>
      </ListBucketResult>`;
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(xml, { status: 200 })));
    await expect(storage.listObjectKeys("videos/u1/")).resolves.toEqual({
      keys: ["videos/u1/a1/r1.mp4", "videos/u1/a1/r1.thumb.jpg"],
      nextCursor: "tok&1",
    });
    // Same signed-`Request` shape as above: read the URL off the request, not a
    // separate first-argument string.
    const request = vi.mocked(fetch).mock.calls[0]?.[0] as Request;
    const url = new URL(request.url);
    expect(url.searchParams.get("list-type")).toBe("2");
    expect(url.searchParams.get("prefix")).toBe("videos/u1/");
  });
});

describe("createR2Storage endpoint", () => {
  it("signs against a given endpoint, such as a jurisdiction host", async () => {
    const eu = createR2Storage({
      endpoint: "https://acct123.eu.r2.cloudflarestorage.com/",
      accessKeyId: "AKIAEXAMPLE",
      secretAccessKey: "secretEXAMPLE",
      bucket: "kaipu-recordings",
    });

    const url = new URL(await eu.createDownloadUrl("videos/u1/a1/r1.mp4"));

    expect(url.host).toBe("acct123.eu.r2.cloudflarestorage.com");
    expect(url.pathname).toBe("/kaipu-recordings/videos/u1/a1/r1.mp4");
  });
});

describe("createR2Storage retries", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("gives up on a failing store after two retries", async () => {
    const fetchMock = vi.fn().mockImplementation(async () => new Response(null, { status: 503 }));
    vi.stubGlobal("fetch", fetchMock);
    // aws4fetch sleeps `Math.random() * backoff` between attempts.
    const random = vi.spyOn(Math, "random").mockReturnValue(0);
    try {
      await expect(storage.deleteObject("videos/u1/a1/r1.mp4")).rejects.toThrow(/503/);
      expect(fetchMock).toHaveBeenCalledTimes(3);
    } finally {
      random.mockRestore();
    }
  });
});

describe("createR2Storage.listObjects", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("returns each key with its upload time, and null when the listing gives none", async () => {
    const xml = `<?xml version="1.0"?><ListBucketResult><IsTruncated>false</IsTruncated>
      <Contents><Key>videos/u1/a1/r1.mp4</Key><LastModified>2026-11-01T10:20:30.000Z</LastModified><Size>1</Size></Contents>
      <Contents><Key>videos/u1/a1/r2.mp4</Key></Contents>
      </ListBucketResult>`;
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(xml, { status: 200 })));

    await expect(storage.listObjects("videos/u1/")).resolves.toEqual({
      objects: [
        { key: "videos/u1/a1/r1.mp4", lastModified: new Date("2026-11-01T10:20:30.000Z") },
        { key: "videos/u1/a1/r2.mp4", lastModified: null },
      ],
      nextCursor: null,
    });
  });
});
