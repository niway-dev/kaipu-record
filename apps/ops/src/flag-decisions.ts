import { featureRegistry } from "./feature-registry";
import { bearerMatches } from "./ops-secret";

export type FlagDecision = "on" | "off";

/**
 * What ops decided for one Kaipu user, or for a signed-out caller. On and Off are for everyone;
 * Targeted, or never saved, is `on` for the people picked in "Manage people" and left out for the
 * rest, because ops does not decide for them.
 */
export async function readFlagDecisions(
  db: D1Database,
  userId?: string,
): Promise<Record<string, FlagDecision>> {
  const [states, grants] = await db.batch<{ key: string; mode: string }>([
    db.prepare('select "key", "mode" from "featureState"'),
    db
      .prepare(
        `select "key", 'on' as "mode" from "featureGrant" where "userId" = ? and "source" = 'granted'`,
      )
      .bind(userId ?? ""),
  ]);
  const decisions: Record<string, FlagDecision> = {};
  // Grants first, so a saved On or Off wins over them.
  for (const { key, mode } of [...grants!.results, ...states!.results]) {
    if (!Object.hasOwn(featureRegistry, key)) continue;
    if (mode === "on" || mode === "off") decisions[key] = mode;
  }
  return decisions;
}

const answer = (body: unknown, status: number, headers: Record<string, string> = {}) =>
  Response.json(body, { status, headers: { ...headers, "Cache-Control": "no-store" } });

/**
 * `GET /internal/flag-decisions?userId=…`, for the API. Access does not stand in front of it, so
 * the secret is all that protects it. The user id is never logged.
 */
export async function answerFlagDecisions(
  request: Request,
  db: D1Database,
  secret: string,
): Promise<Response> {
  if (!(await bearerMatches(request.headers.get("authorization"), secret))) {
    return answer({ error: "unauthorized" }, 401, { "WWW-Authenticate": "Bearer" });
  }
  try {
    const userId = new URL(request.url).searchParams.get("userId") ?? undefined;
    return answer(await readFlagDecisions(db, userId), 200);
  } catch (error) {
    console.error("ops: flag read failed", error instanceof Error ? error.name : "error");
    return answer({ error: "unavailable" }, 503);
  }
}
