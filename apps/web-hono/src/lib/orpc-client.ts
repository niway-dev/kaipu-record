import { contract as apiContract } from "@kaipu/api-contract";
import { createORPCClient } from "@orpc/client";
import { oc, type ContractRouterClient } from "@orpc/contract";
import { OpenAPILink } from "@orpc/openapi-client/fetch";
import type { JsonifiedClient } from "@orpc/openapi-client";
import { createTanstackQueryUtils } from "@orpc/tanstack-query";
import { recordingContract } from "server-hono/recording-contract";

/** The recordings routes exist only on the old server, so they are not in the shared contract. */
const contract = oc.router({ ...apiContract, recording: recordingContract });

type Client = JsonifiedClient<ContractRouterClient<typeof contract>>;

const link = new OpenAPILink(contract, {
  url: () =>
    typeof window !== "undefined"
      ? `${window.location.origin}/api/v1`
      : "http://localhost:3000/api/v1",
  fetch: (request, init) => globalThis.fetch(request, { ...init, credentials: "include" }),
});

export const client: Client = createORPCClient(link);

export const orpc = createTanstackQueryUtils(client);
