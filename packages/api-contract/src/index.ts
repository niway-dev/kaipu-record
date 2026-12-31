/**
 * The `/api/v1` contract: what both servers implement and the web client calls. It also holds the
 * HTTP shape of the errors, so two servers cannot answer one domain error differently.
 */
import { oc } from "@orpc/contract";

import { cloudContract } from "./cloud.contract";
import { flagsContract } from "./flags.contract";
import { meContract } from "./me.contract";
import { workspaceDirectoryContract } from "./workspace-directory.contract";

export const contract = oc.router({
  me: meContract,
  cloud: cloudContract,
  workspaceDirectory: workspaceDirectoryContract,
  flags: flagsContract,
});

export type Contract = typeof contract;

export { accountContract } from "./account.contract";

export { cloudContract, flagsContract, meContract, workspaceDirectoryContract };
export { toOrpcError } from "./cloud-errors";
export { setPasswordInputSchema } from "./me.contract";
export { setPasswordForSession, type SetPasswordApi } from "./set-password";
export { apiResponseSchema, errorSchema, paginatedApiResponseSchema } from "./shared.contract";
