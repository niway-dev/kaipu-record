import { serverDiscoverySchema, type ServerDiscovery } from "@kaipu/domain/schemas";

export const DISCOVERY_PATH = "/.well-known/kaipu.json";

/**
 * What this server offers, read once when the app starts. Nothing about the server is built into
 * the bundle, so one build serves every deployment. Throws when the server does not answer with a
 * Kaipu document.
 */
export async function readDiscovery(fetcher: typeof fetch = fetch): Promise<ServerDiscovery> {
  const response = await fetcher(DISCOVERY_PATH, { headers: { accept: "application/json" } });
  if (!response.ok) throw new Error(`Discovery answered ${response.status}`);
  return serverDiscoverySchema.parse(await response.json());
}
