import { createProxyHandler } from "@kaipu/infra-cloudflare";
import { env } from "@/env/server";

export function cloudProxy(request: Request): Promise<Response> {
  return createProxyHandler({
    backendUrl: env.KAIPU_API_URL,
    proxySecret: env.WEB_PROXY_SECRET,
    logPrefix: "cloud-proxy",
  })(request);
}
