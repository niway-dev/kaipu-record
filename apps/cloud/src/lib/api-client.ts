import { accountContract, contract } from "@kaipu/api-contract";
import { createORPCClient } from "@orpc/client";
import type { ContractRouterClient } from "@orpc/contract";
import type { JsonifiedClient } from "@orpc/openapi-client";
import { OpenAPILink } from "@orpc/openapi-client/fetch";

/** The shared routes, plus the ones only Kaipu Cloud serves. */
const cloudContract = { ...contract, account: accountContract };

type Client = JsonifiedClient<ContractRouterClient<typeof cloudContract>>;

/** The server that served the page is the server it talks to: one origin, cookie session. */
const link = new OpenAPILink(cloudContract, {
  url: () => `${window.location.origin}/api/v1`,
  // Looked up per call, so a test can stand in for the network after this module loads.
  fetch: (request, init) => globalThis.fetch(request, { ...init, credentials: "include" }),
});

export const client: Client = createORPCClient(link);
