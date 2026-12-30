/**
 * `/.well-known/kaipu.json`. Public, so it says only what a sign-in screen needs: never a
 * version of a dependency, the allow-list, an account count or anything about ops.
 */
import { SERVER_PROTOCOL_VERSION, type ServerDiscovery } from "@kaipu/domain/schemas";

import { httpAction } from "../_generated/server";
import { ConfigError, getEnv, getStorageEnv } from "./env";

/** True only with a complete bucket: half a configuration cannot take an upload. */
function hasBucket(): boolean {
  try {
    return getStorageEnv() !== null;
  } catch (err) {
    if (!(err instanceof ConfigError)) throw err;
    console.error(err.message);
    return false;
  }
}

export const discovery = httpAction(async () => {
  let env;
  try {
    env = getEnv();
  } catch (err) {
    if (!(err instanceof ConfigError)) throw err;
    console.error(err.message);
    return Response.json(
      { data: null, error: { message: "This server is not configured yet." } },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
  const document: ServerDiscovery = {
    product: "kaipu",
    protocolVersion: SERVER_PROTOCOL_VERSION,
    name: env.serverName,
    webUrl: env.siteUrl,
    authMethods: {
      emailPassword: true,
      google: env.google !== null,
      passwordReset: env.email !== null,
    },
    signup: env.signup.mode,
    capabilities: { cloudUploads: hasBucket(), workspaceDirectory: true },
  };
  return Response.json(document, { headers: { "Cache-Control": "public, max-age=300" } });
});
