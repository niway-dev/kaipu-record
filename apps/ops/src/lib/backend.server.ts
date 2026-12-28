import { env } from "cloudflare:workers";
import { createServiceFetch } from "@kaipu/infra-cloudflare";
import { createOpsProxy } from "./proxy.server";

export const apiFetch = createServiceFetch(() => env.API_SERVICE);

export const proxyAuth = createOpsProxy(apiFetch);
