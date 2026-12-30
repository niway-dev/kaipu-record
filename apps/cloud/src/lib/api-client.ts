import { contract } from "@kaipu/api-contract";
import { createORPCClient } from "@orpc/client";
import type { ContractRouterClient } from "@orpc/contract";
import type { JsonifiedClient } from "@orpc/openapi-client";
import { OpenAPILink } from "@orpc/openapi-client/fetch";

type Client = JsonifiedClient<ContractRouterClient<typeof contract>>;

/** The server that served the page is the server it talks to: one origin, cookie session. */
const link = new OpenAPILink(contract, {
  url: () => `${window.location.origin}/api/v1`,
  // Looked up per call, so a test can stand in for the network after this module loads.
  fetch: (request, init) => globalThis.fetch(request, { ...init, credentials: "include" }),
});

export const client: Client = createORPCClient(link);
