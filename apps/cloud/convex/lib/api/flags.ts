/** Ops switches. Public. */
import { flagsContract } from "@kaipu/api-contract";
import { implement } from "@orpc/server";

import type { ApiContext } from "./context";

const impl = implement(flagsContract).$context<ApiContext>();

export const flagsRouter = impl.router({
  // No ops link yet: "no decision", which never turns a flag on.
  read: impl.read.handler(() => ({ data: { available: false, flags: {} }, error: null })),
});
