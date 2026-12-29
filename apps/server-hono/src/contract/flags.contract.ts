import { opsFlagsSchema } from "@kaipu/domain/schemas";
import { oc } from "@orpc/contract";
import { apiResponseSchema } from "./shared.contract";

/** Ops switches, for every install. Public: the desktop reads them signed out too. */
export const flagsContract = {
  read: oc.route({ method: "GET", path: "/flags" }).output(apiResponseSchema(opsFlagsSchema)),
};
