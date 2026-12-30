import { describe, expect, it, vi } from "vitest";

import { DISCOVERY, fakeDiscoveryResponse } from "@/test/discovery";
import { readDiscovery } from "./discovery";

describe("readDiscovery", () => {
  it("reads the document and ignores fields it does not know", async () => {
    const fetcher = vi.fn(async () => fakeDiscoveryResponse({ ...DISCOVERY, newer: true }));
    await expect(readDiscovery(fetcher)).resolves.toEqual(DISCOVERY);
    expect(fetcher).toHaveBeenCalledWith("/.well-known/kaipu.json", expect.anything());
  });

  it.each([
    ["the app's own HTML fallback", new Response("<!doctype html>", { status: 200 })],
    ["a missing route", new Response("{}", { status: 404 })],
    ["another product", fakeDiscoveryResponse({ ...DISCOVERY, product: "other" })],
    ["a newer protocol", fakeDiscoveryResponse({ ...DISCOVERY, protocolVersion: 2 })],
  ])("refuses %s", async (_label, response) => {
    await expect(readDiscovery(async () => response)).rejects.toThrow();
  });
});
