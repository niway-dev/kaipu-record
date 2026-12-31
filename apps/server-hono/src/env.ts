import { env as cfEnv } from "cloudflare:workers";
import { parseEnv, serverEnvSchema } from "@kaipu/infra-env";

export const env = parseEnv(serverEnvSchema, cfEnv);

/** Ops switches over a service binding, parsed where they are read; absent without the binding. */
export const opsFlags = (cfEnv as { OPS_FLAGS?: { read(userId?: string): Promise<object> } })
  .OPS_FLAGS;
