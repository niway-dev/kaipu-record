import { FLAG_NAMES, type FlagName } from "./analytics";

/**
 * What the ops panel decided, for everyone (features/ops-panel). A flag with no entry is undecided.
 * In `src/shared`, so no value import from a workspace package (CLAUDE.md preload rule):
 * `ops-flags.test.ts` pins the wire values against the domain schema.
 */
export type OpsFlags = Partial<Record<FlagName, "on" | "off">>;

/** Process argument main hands every renderer window; the preload reads it back. */
export const OPS_FLAGS_ARG = "--kaipu-ops-flags=";

/** Keep the flags this build knows with a value it understands; drop everything else. */
export function parseOpsFlags(value: unknown): OpsFlags {
  if (typeof value !== "object" || value === null) return {};
  const answer = value as Record<string, unknown>;
  const flags: OpsFlags = {};
  for (const name of FLAG_NAMES) {
    if (!Object.hasOwn(answer, name)) continue;
    const decision = answer[name];
    if (decision === "on" || decision === "off") flags[name] = decision;
  }
  return flags;
}

/** The process argument that carries the decisions to a renderer. */
export function opsFlagsArg(flags: OpsFlags): string {
  return `${OPS_FLAGS_ARG}${JSON.stringify(flags)}`;
}

/** Read the decisions back from `process.argv` (preload side); empty when absent or malformed. */
export function readOpsFlagsArg(argv: readonly string[]): OpsFlags {
  const arg = argv.find((entry) => entry.startsWith(OPS_FLAGS_ARG));
  if (!arg) return {};
  try {
    return parseOpsFlags(JSON.parse(arg.slice(OPS_FLAGS_ARG.length)));
  } catch {
    return {};
  }
}
