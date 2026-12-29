import { env as cfEnv } from "cloudflare:workers";
import { parseEnv, serverEnvSchema } from "@kaipu/infra-env";

export const env = parseEnv(serverEnvSchema, cfEnv);

/** Ops switches over a service binding; absent where the Worker runs without it. */
export const opsFlags = (cfEnv as { OPS_FLAGS?: { read(): Promise<Record<string, "on" | "off">> } })
  .OPS_FLAGS;
