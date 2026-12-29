import { oc } from "@orpc/contract";
import { cloudContract } from "./cloud.contract";
import { flagsContract } from "./flags.contract";
import { meContract } from "./me.contract";
import { recordingContract } from "./recording.contract";
import { workspaceDirectoryContract } from "./workspace-directory.contract";

export const contract = oc.router({
  me: meContract,
  recording: recordingContract,
  cloud: cloudContract,
  workspaceDirectory: workspaceDirectoryContract,
  flags: flagsContract,
});

export { cloudContract, flagsContract, meContract, recordingContract, workspaceDirectoryContract };

export type Contract = typeof contract;
