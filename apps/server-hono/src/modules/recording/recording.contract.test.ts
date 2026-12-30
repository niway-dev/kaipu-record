import { OpenAPIHandler } from "@orpc/openapi/fetch";
import { implement } from "@orpc/server";
import { describe, expect, it } from "vitest";
import { recordingContract } from "./recording.contract";

/**
 * NIW2-323 (F-2) at the HTTP boundary: the REAL contract behind stub handlers, so routing is
 * exactly what production runs.
 */
const impl = implement(recordingContract);
const handler = new OpenAPIHandler(
  impl.router({
    list: impl.list.handler(() => ({ data: [], error: null })),
    downloadUrl: impl.downloadUrl.handler(() => {
      throw new Error("not used");
    }),
    delete: impl.delete.handler(() => ({ data: { success: true }, error: null })),
  }),
);

async function call(method: string, path: string, body?: unknown) {
  const request = new Request(`http://api.test/api/v1${path}`, {
    method,
    headers: body ? { "content-type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const { matched, response } = await handler.handle(request, { prefix: "/api/v1", context: {} });
  // Mirrors index.ts: an unmatched route falls through to Hono's 404.
  return matched && response ? response.status : 404;
}

describe("F-2: the legacy recordings upload routes are gone", () => {
  it("POST /recordings and POST /recordings/{id}/confirm do not match any route", async () => {
    expect(await call("POST", "/recordings", { filename: "a.mp4", contentType: "video/mp4" })).toBe(
      404,
    );
    expect(await call("POST", `/recordings/${crypto.randomUUID()}/confirm`)).toBe(404);
    expect(Object.keys(recordingContract).sort()).toEqual(["delete", "downloadUrl", "list"]);
  });

  it("the read and delete routes the web dashboard uses still answer", async () => {
    expect(await call("GET", "/recordings")).toBe(200);
    expect(await call("DELETE", `/recordings/${crypto.randomUUID()}`)).toBe(200);
  });
});
