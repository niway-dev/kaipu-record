import { opsFlagDecisionsSchema } from "@kaipu/domain/schemas";
import type { OpsFlags } from "@kaipu/domain/schemas";
import { implement } from "@orpc/server";
import { flagsContract } from "../../contract/flags.contract";
import { opsFlags } from "../../env";

const impl = implement(flagsContract).$context<{ headers: Headers }>();

/** Any failure answers "no decision", so an ops outage never turns a flag on. */
async function readOpsFlags(): Promise<OpsFlags> {
  try {
    if (!opsFlags) return { available: false, flags: {} };
    // Workers RPC adds a Symbol.dispose key, which z.record refuses; keep the string keys only.
    const answer = Object.fromEntries(Object.entries(await opsFlags.read()));
    return { available: true, flags: opsFlagDecisionsSchema.parse(answer) };
  } catch (error) {
    console.error("flags: ops read failed", error instanceof Error ? error.name : "error");
    return { available: false, flags: {} };
  }
}

export const flagsRouter = impl.router({
  read: impl.read.handler(async () => ({ data: await readOpsFlags(), error: null })),
});
