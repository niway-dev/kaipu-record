/** `/.well-known/kaipu.json`: what an unsigned caller learns about this server. */
import { SERVER_DISCOVERY_PATH, serverDiscoverySchema } from "@kaipu/domain/schemas";
import { describe, expect, it, vi } from "vitest";

import { R2_ENV } from "./cloudBucket";
import { deployment, EMAIL_ENV, GOOGLE_ENV, SITE, setupTestDeployment } from "./helpers";

setupTestDeployment();

const get = () => deployment().fetch(SERVER_DISCOVERY_PATH);
const set = (env: Record<string, string>) => {
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
};

describe("discovery", () => {
  it("describes a server with nothing configured", async () => {
    set({ SIGNUP_MODE: "" });

    const response = await get();

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("public, max-age=300");
    const document = await response.json();
    expect(serverDiscoverySchema.parse(document)).toEqual(document);
    expect(document).toEqual({
      product: "kaipu",
      protocolVersion: 1,
      name: "kaipu.test",
      webUrl: SITE,
      authMethods: { emailPassword: true, google: false, passwordReset: false },
      signup: "allowlist",
      capabilities: { cloudUploads: false, workspaceDirectory: true },
    });
  });

  it("describes a configured server, and nothing of its settings", async () => {
    set({
      ...R2_ENV,
      ...GOOGLE_ENV,
      ...EMAIL_ENV,
      SITE_URL: "https://record.example.test/",
      SERVER_NAME: "Acme recordings",
      SIGNUP_ALLOWED_EMAILS: "secret@example.test",
      ADMIN_USER_IDS: "admin-id",
    });

    // The whole document: a new field has to be added here on purpose.
    expect(await (await get()).json()).toEqual({
      product: "kaipu",
      protocolVersion: 1,
      name: "Acme recordings",
      webUrl: "https://record.example.test",
      authMethods: { emailPassword: true, google: true, passwordReset: true },
      signup: "open",
      capabilities: { cloudUploads: true, workspaceDirectory: true },
    });
  });

  it("says uploads are unavailable with half a bucket", async () => {
    set({ R2_BUCKET: "bucket" });

    const response = await get();

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ capabilities: { cloudUploads: false } });
  });

  it("answers 503, uncached, on a server that cannot sign anyone in", async () => {
    set({ BETTER_AUTH_SECRET: "" });

    const response = await get();

    expect(response.status).toBe(503);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });
});
