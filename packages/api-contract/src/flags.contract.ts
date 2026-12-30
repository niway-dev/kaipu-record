import { opsFlagsSchema } from "@kaipu/domain/schemas";
import { oc } from "@orpc/contract";
import { apiResponseSchema } from "./shared.contract";

/** Ops switches. Public: the desktop reads them signed out too; a session adds the caller's own. */
export const flagsContract = {
  read: oc.route({ method: "GET", path: "/flags" }).output(apiResponseSchema(opsFlagsSchema)),
};
