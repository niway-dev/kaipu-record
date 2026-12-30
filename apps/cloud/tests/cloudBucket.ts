/** A bucket behind `fetch`: HEAD, DELETE and ListObjectsV2, the calls the R2 adapter makes. */
import { vi } from "vitest";

export const R2_ENV = {
  R2_ENDPOINT: "https://r2.test",
  R2_BUCKET: "bucket",
  R2_ACCESS_KEY_ID: "dummy-key-id",
  R2_SECRET_ACCESS_KEY: "dummy-secret",
};

export interface StoredObject {
  size: number;
  contentType?: string;
  sha256?: string;
  lastModified: Date;
}

export const bucket = {
  objects: new Map<string, StoredObject>(),
  pageSize: 1000,
  failDeletes: false,
  failLists: new Set<string>(),
  put(key: string, object: Partial<StoredObject> = {}) {
    this.objects.set(key, { size: 1, lastModified: new Date(0), ...object });
  },
};

/** Call from a `beforeEach` registered after `setupTestDeployment`. */
export function stubBucket(): void {
  bucket.objects.clear();
  bucket.pageSize = 1000;
  bucket.failDeletes = false;
  bucket.failLists.clear();
  const otherwise = globalThis.fetch;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (url.host !== "r2.test") return otherwise(input, init);

    const key = url.pathname.split("/").slice(2).join("/");
    if (request.method === "GET" && url.searchParams.get("list-type") === "2") {
      const prefix = url.searchParams.get("prefix") ?? "";
      if (bucket.failLists.has(prefix)) return new Response(null, { status: 403 });
      const after = url.searchParams.get("continuation-token") ?? "";
      const keys = [...bucket.objects.keys()]
        .filter((k) => k.startsWith(prefix) && k > after)
        .sort();
      const page = keys.slice(0, bucket.pageSize);
      const truncated = keys.length > page.length;
      const contents = page
        .map(
          (k) =>
            `<Contents><Key>${k}</Key><LastModified>${bucket.objects.get(k)!.lastModified.toISOString()}</LastModified></Contents>`,
        )
        .join("");
      const token = truncated
        ? `<NextContinuationToken>${page[page.length - 1]}</NextContinuationToken>`
        : "";
      return new Response(
        `<ListBucketResult><IsTruncated>${truncated}</IsTruncated>${token}${contents}</ListBucketResult>`,
      );
    }
    if (request.method === "HEAD") {
      const object = bucket.objects.get(key);
      if (!object) return new Response(null, { status: 404 });
      return new Response(null, {
        headers: {
          "content-length": String(object.size),
          "content-type": object.contentType ?? "application/octet-stream",
          ...(object.sha256 ? { "x-amz-checksum-sha256": object.sha256 } : {}),
        },
      });
    }
    if (request.method === "DELETE") {
      if (bucket.failDeletes) return new Response(null, { status: 403 });
      bucket.objects.delete(key);
      return new Response(null, { status: 204 });
    }
    throw new Error(`unexpected bucket call: ${request.method}`);
  });
}
