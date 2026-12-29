import { opsFlagDecisionsSchema } from "@kaipu/domain/schemas";
import type { OpsFlags } from "@kaipu/domain/schemas";
import { implement } from "@orpc/server";
import { flagsContract } from "../../contract/flags.contract";
import { opsFlags } from "../../env";
import { auth } from "../../lib/auth";

const impl = implement(flagsContract).$context<{ headers: Headers }>();

/** The signed-in user, or undefined. An invalid or expired session reads as signed out. */
async function currentUserId(headers: Headers): Promise<string | undefined> {
  if (!headers.has("authorization") && !headers.has("cookie")) return undefined;
  // No cookie cache, as in authMiddleware: a revoked session stops counting at once.
  const session = await auth.api.getSession({ headers, query: { disableCookieCache: true } });
  return session?.user.id;
}

/** Any failure answers "no decision", so an ops or session outage never turns a flag on. */
async function readOpsFlags(headers: Headers): Promise<OpsFlags> {
  try {
    if (!opsFlags) return { available: false, flags: {} };
    // Workers RPC adds a Symbol.dispose key, which z.record refuses; keep the string keys only.
    const answer = Object.fromEntries(
      Object.entries(await opsFlags.read(await currentUserId(headers))),
    );
    return { available: true, flags: opsFlagDecisionsSchema.parse(answer) };
  } catch (error) {
    console.error("flags: ops read failed", error instanceof Error ? error.name : "error");
    return { available: false, flags: {} };
  }
}

export const flagsRouter = impl.router({
  read: impl.read.handler(async ({ context }) => ({
    data: await readOpsFlags(context.headers),
    error: null,
  })),
});
