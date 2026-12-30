/** The asset routes over HTTP: one upload through its life, and a server with no bucket. */
import type { CloudAssetSummary } from "@kaipu/domain/schemas";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { data, signedIn } from "./apiClient";
import { bucket, R2_ENV, stubBucket } from "./cloudBucket";
import { deployment, events, setupTestDeployment } from "./helpers";

setupTestDeployment(R2_ENV);
beforeEach(stubBucket);

const SHA = "47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=";
const intent = () => ({
  assetId: crypto.randomUUID(),
  intentKey: crypto.randomUUID(),
  kind: "recording",
  title: "A private title",
  contentType: "video/mp4",
  sizeBytes: 600,
  contentSha256: SHA,
});

interface Reserved {
  revisionId: string;
  status: string;
  ticket: { url: string } | null;
}

describe("asset routes", () => {
  it("reserves, confirms, lists, downloads and deletes one recording", async () => {
    const t = deployment();
    const ada = await signedIn(t, "ada@example.com");
    const body = intent();

    const created = await ada.call("/assets/upload-intents", { method: "POST", body });
    expect(created.status).toBe(201);
    const { revisionId, ticket } = await data<Reserved>(created);
    expect(ticket?.url).toContain("https://r2.test/bucket/");

    const key = new URL(ticket!.url).pathname.split("/").slice(2).join("/");
    bucket.put(key, { size: 600, contentType: "video/mp4", sha256: SHA });
    const base = `/assets/${body.assetId}`;
    const confirmed = await ada.call(`${base}/revisions/${revisionId}/confirm`, {
      method: "POST",
    });
    expect(confirmed.status).toBe(200);

    const list = await data<{ items: CloudAssetSummary[] }>(await ada.call("/assets?limit=10"));
    expect(list.items.map((item) => item.assetId)).toEqual([body.assetId]);
    expect((await ada.call(base)).status).toBe(200);
    const download = await data<{ downloadUrl: string }>(await ada.call(`${base}/download-url`));
    expect(download.downloadUrl).toContain(key);

    const excluded = await ada.call(`${base}/auto-upload-exclusion`, {
      method: "POST",
      body: { excluded: true },
    });
    expect(excluded.status).toBe(200);

    const removed = await ada.call(`${base}/cloud`, { method: "DELETE" });
    expect(removed.status).toBe(200);
    expect(events().map((event) => event.name)).toEqual(
      expect.arrayContaining(["cloud.intent.created", "cloud.confirm.ok", "cloud.delete.ok"]),
    );
  });

  it("answers 404 for another account's asset", async () => {
    const t = deployment();
    const ada = await signedIn(t, "ada@example.com");
    const bob = await signedIn(t, "bob@example.com");
    const body = intent();
    const created = await ada.call("/assets/upload-intents", { method: "POST", body });
    const { revisionId } = await data<Reserved>(created);
    const base = `/assets/${body.assetId}`;

    expect((await bob.call(base)).status).toBe(404);
    expect((await bob.call(`${base}/download-url`)).status).toBe(404);
    expect((await bob.call(`${base}/cloud`, { method: "DELETE" })).status).toBe(404);
    const cancel = await bob.call(`${base}/revisions/${revisionId}/cancel`, { method: "POST" });
    expect(cancel.status).toBe(404);
    expect((await ada.call(base)).status).toBe(200);
  });

  it("answers a conflict with the structured error the desktop reads", async () => {
    const t = deployment();
    const ada = await signedIn(t, "ada@example.com");
    const body = intent();
    await ada.call("/assets/upload-intents", { method: "POST", body });
    await t.run(async (ctx) => {
      const asset = await ctx.db.query("cloudAssets").first();
      await ctx.db.patch(asset!._id, { deletedAt: Date.now() });
    });

    const response = await ada.call("/assets/upload-intents", {
      method: "POST",
      body: { ...body, intentKey: crypto.randomUUID() },
    });

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ data: { kind: "asset-conflict" } });
  });

  it("refuses a cursor it could not have issued", async () => {
    const t = deployment();
    const ada = await signedIn(t, "ada@example.com");

    expect((await ada.call("/assets?cursor=garbage!")).status).toBe(400);
  });

  it.each([
    ["no bucket", { R2_ENDPOINT: "", R2_BUCKET: "", R2_ACCESS_KEY_ID: "" }],
    ["half a bucket", {}],
  ])("answers 503 for a transfer on a server with %s", async (_name, others) => {
    const t = deployment();
    const ada = await signedIn(t, "ada@example.com");
    for (const [name, value] of Object.entries({ R2_SECRET_ACCESS_KEY: "", ...others })) {
      vi.stubEnv(name, value);
    }

    const response = await ada.call("/assets/upload-intents", { method: "POST", body: intent() });

    expect(response.status).toBe(503);
    expect((await ada.call("/assets")).status).toBe(200);
    expect((await ada.call("/me/storage")).status).toBe(200);
    expect(await t.run((ctx) => ctx.db.query("cloudRevisions").collect())).toEqual([]);
  });
});
