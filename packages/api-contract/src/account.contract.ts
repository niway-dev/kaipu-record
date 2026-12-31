import { accountDeletionStatusSchema } from "@kaipu/domain/schemas";
import { oc } from "@orpc/contract";

import { apiResponseSchema } from "./shared.contract";

const status = apiResponseSchema(accountDeletionStatusSchema);

/**
 * Account deletion with a grace period. Served by Kaipu Cloud only, so it stays out of the shared
 * `contract`. An account scheduled for deletion can call these three and nothing else.
 */
export const accountContract = {
  deletionStatus: oc.route({ method: "GET", path: "/me/account-deletion" }).output(status),
  requestDeletion: oc.route({ method: "POST", path: "/me/account-deletion" }).output(status),
  restore: oc.route({ method: "POST", path: "/me/account-deletion/restore" }).output(status),
};
