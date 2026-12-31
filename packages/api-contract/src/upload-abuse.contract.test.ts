import { encodeAssetCursor } from "@kaipu/domain/schemas";
import { OpenAPIHandler } from "@orpc/openapi/fetch";
import { implement } from "@orpc/server";
import { describe, expect, it } from "vitest";
import { cloudContract, contract } from "./index";

/**
 * NIW2-323 (F-2, F-9) at the HTTP boundary. This mounts the REAL contract behind stub handlers:
 * routing and input validation are exactly what production runs, only the handler bodies are fake.
 */
const impl = implement({ list: cloudContract.list });
let listCalls = 0;
const router = impl.router({
  list: impl.list.handler(() => {
    listCalls += 1;
    return { data: { items: [], nextCursor: null }, error: null };
  }),
});
const handler = new OpenAPIHandler(router);

async function call(path: string) {
  const request = new Request(`http://api.test/api/v1${path}`);
  const { matched, response } = await handler.handle(request, { prefix: "/api/v1", context: {} });
  return matched && response ? response.status : 404;
}

describe("F-2: no recordings routes", () => {
  it("the shared contract declares none", () => {
    expect(Object.keys(contract).sort()).toEqual(["cloud", "flags", "me", "workspaceDirectory"]);
  });
});

describe("F-9: the asset-list cursor is validated before any handler runs", () => {
  it("rejects a cursor the repository could not have issued with 400", async () => {
    listCalls = 0;
    for (const cursor of [
      "garbage!",
      btoa("1760000000000:not-a-uuid"),
      btoa(`99999999999999999999:${crypto.randomUUID()}`).replace(/=+$/, ""),
      "A".repeat(300),
    ]) {
      expect(await call(`/assets?cursor=${encodeURIComponent(cursor)}`), cursor).toBe(400);
    }
    expect(listCalls).toBe(0);
  });

  it("accepts a cursor produced by the shared encoder, and no cursor at all", async () => {
    const cursor = encodeAssetCursor(new Date("2026-10-12T08:00:00Z"), crypto.randomUUID());
    expect(await call(`/assets?cursor=${cursor}`)).toBe(200);
    expect(await call("/assets")).toBe(200);
  });
});
