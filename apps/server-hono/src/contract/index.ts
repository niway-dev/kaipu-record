import { oc } from "@orpc/contract";
import { cloudContract } from "./cloud.contract";
import { meContract } from "./me.contract";
import { recordingContract } from "./recording.contract";
import { workspaceDirectoryContract } from "./workspace-directory.contract";

export const contract = oc.router({
  me: meContract,
  recording: recordingContract,
  cloud: cloudContract,
  workspaceDirectory: workspaceDirectoryContract,
});

export { cloudContract, meContract, recordingContract, workspaceDirectoryContract };

export type Contract = typeof contract;
