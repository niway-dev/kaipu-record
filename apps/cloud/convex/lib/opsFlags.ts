/**
 * The ops panel's switches, read over HTTP. Every failure answers "no decision", so an ops outage
 * never turns a flag on.
 */
import { opsFlagDecisionsSchema, type OpsFlags } from "@kaipu/domain/schemas";

import { getOpsLink } from "./env";

export const OPS_FLAGS_TIMEOUT_MS = 1_500;

async function fetchDecisions(url: URL, secret: string, signal: AbortSignal) {
  const response = await fetch(url, {
    headers: { authorization: `Bearer ${secret}` },
    // A redirect is a wrong address or a sign-in page, never an answer.
    redirect: "manual",
    signal,
  });
  if (response.status !== 200) throw new Error(`status ${response.status}`);
  return opsFlagDecisionsSchema.parse(await response.json());
}

/**
 * `userId` adds that person's grants; `undefined` asks as signed out. It is a function so that a
 * server with no ops panel never reads a session, and a session that cannot be read answers
 * "no decision" too.
 */
export async function readOpsFlags(userId: () => Promise<string | undefined>): Promise<OpsFlags> {
  const unavailable: OpsFlags = { available: false, flags: {} };
  const link = getOpsLink();
  if (!link) return unavailable;

  const abort = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const url = new URL("/internal/flag-decisions", link.origin);
    const user = await userId();
    if (user) url.searchParams.set("userId", user);
    // A race as well as the signal: the answer is late whether or not the runtime cancels it.
    const late = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        abort.abort();
        reject(new Error("timeout"));
      }, OPS_FLAGS_TIMEOUT_MS);
    });
    const flags = await Promise.race([fetchDecisions(url, link.secret, abort.signal), late]);
    return { available: true, flags };
  } catch (error) {
    // The class only: a fetch error's message can carry the URL, and the URL carries the user id.
    console.error("flags: ops read failed", error instanceof Error ? error.name : "error");
    return unavailable;
  } finally {
    clearTimeout(timer);
  }
}
