import type { ServerDiscovery } from "@kaipu/domain/schemas";

/** The document step 04 will serve, with everything offered. */
export const DISCOVERY: ServerDiscovery = {
  product: "kaipu",
  protocolVersion: 1,
  name: "Ana's Kaipu",
  webUrl: "https://example-123.convex.site",
  authMethods: { emailPassword: true, google: true, passwordReset: true },
  signup: "open",
  capabilities: { cloudUploads: true, workspaceDirectory: true },
};

export function fakeDiscoveryResponse(document: unknown = DISCOVERY): Response {
  return new Response(JSON.stringify(document), {
    headers: { "content-type": "application/json" },
  });
}
