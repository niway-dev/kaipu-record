import { createProxyHandler } from "@kaipu/infra-cloudflare";
import { env } from "@/env/server";

/** Passes a request to Kaipu Cloud as the website: the one way this Worker talks to it. */
export function cloudProxy(request: Request): Promise<Response> {
  return createProxyHandler({
    backendUrl: env.KAIPU_API_URL,
    proxySecret: env.WEB_PROXY_SECRET,
    logPrefix: "cloud-proxy",
  })(request);
}
