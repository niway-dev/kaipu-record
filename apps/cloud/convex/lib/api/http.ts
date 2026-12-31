/**
 * `/api/v1` over HTTP actions: the shared contract, served by oRPC's OpenAPI handler. The web app
 * shares this origin and the desktop calls from its main process, so there is no CORS.
 */
import { accountContract, contract } from "@kaipu/api-contract";
import { OpenAPIHandler } from "@orpc/openapi/fetch";
import { implement, onError, ORPCError } from "@orpc/server";

import { httpAction, type ActionCtx } from "../../_generated/server";
import { isRequestAllowed } from "../csrf";
import { ConfigError, getEnv, getLimits } from "../env";
import { logEvent } from "../events";
import { accountRouter } from "./account";
import { cloudRouter } from "./cloud";
import type { ApiContext } from "./context";
import { flagsRouter } from "./flags";
import { meRouter } from "./me";
import { workspaceDirectoryRouter } from "./workspaceDirectory";

const router = implement({ ...contract, account: accountContract })
  .$context<ApiContext>()
  .router({
    me: meRouter,
    cloud: cloudRouter,
    workspaceDirectory: workspaceDirectoryRouter,
    flags: flagsRouter,
    account: accountRouter,
  });

const openApi = new OpenAPIHandler(router, {
  interceptors: [
    // oRPC answers 500 without details; without this the logs say nothing either.
    onError((error) => {
      if (error instanceof ORPCError) return;
      logEvent({ name: "api.failed", error: error instanceof Error ? error.name : "unknown" });
    }),
  ],
});

const PRIVATE = "private, no-store";

/** The `{ data, error }` envelope, for the answers that never reach a route. */
function refusal(status: number, message: string): Response {
  return Response.json({ data: null, error: { message } }, { status });
}

async function answer(ctx: ActionCtx, request: Request): Promise<Response> {
  if (request.method === "GET" && new URL(request.url).pathname === "/api/v1/health") {
    return Response.json({ status: "healthy", timestamp: new Date().toISOString() });
  }

  let config: Pick<ApiContext, "env" | "limits">;
  try {
    config = { env: getEnv(), limits: getLimits() };
  } catch (err) {
    if (!(err instanceof ConfigError)) throw err;
    // Variable names and reasons only; the response says nothing about them.
    console.error(err.message);
    return refusal(503, "This server is not configured yet.");
  }

  // The host that can sign in is the host that can write: `trustedOrigins` in auth.ts.
  if (!isRequestAllowed(request, { allowedOrigins: [config.env.siteUrl] })) {
    return refusal(403, "Cross-site request rejected");
  }

  const { matched, response } = await openApi.handle(request, {
    prefix: "/api/v1",
    context: { ctx, headers: request.headers, ...config },
  });
  return matched ? response : refusal(404, "Not found");
}

/** No answer under `/api/v1` may be kept by a shared cache: most depend on who is signed in. */
function uncached(response: Response): Response {
  const headers = new Headers(response.headers);
  headers.set("Cache-Control", PRIVATE);
  return new Response(response.body, { status: response.status, headers });
}

export const apiV1 = httpAction(async (ctx, request) => uncached(await answer(ctx, request)));

/** What a path that does not exist answers. */
export function notFound(): Response {
  return uncached(refusal(404, "Not found"));
}

/** So an unknown API path is never answered by a page. */
export const jsonNotFound = httpAction(async () => notFound());
