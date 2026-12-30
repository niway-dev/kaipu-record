import { describe, expect, it } from "vitest";

import { serverDiscoverySchema } from "./server-discovery";

const document = {
  product: "kaipu",
  protocolVersion: 1,
  name: "Ana's Kaipu",
  webUrl: "https://example-123.convex.site",
  authMethods: { emailPassword: true, google: false, passwordReset: false },
  signup: "allowlist",
  capabilities: { cloudUploads: true, workspaceDirectory: true },
};

describe("serverDiscoverySchema", () => {
  it("accepts the document a server publishes", () => {
    expect(serverDiscoverySchema.parse(document)).toEqual(document);
  });

  it("ignores fields a newer server added", () => {
    const newer = {
      ...document,
      region: "eu",
      capabilities: { ...document.capabilities, comments: true },
    };
    expect(serverDiscoverySchema.parse(newer)).toEqual(document);
  });

  it("rejects a server that is not Kaipu", () => {
    expect(serverDiscoverySchema.safeParse({ ...document, product: "other" }).success).toBe(false);
  });
});
