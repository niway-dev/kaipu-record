import { contract as apiContract } from "@kaipu/api-contract";
import { oc } from "@orpc/contract";
import { implement } from "@orpc/server";
import { cloudRouter } from "./modules/cloud/cloud.router";
import { flagsRouter } from "./modules/flags/flags.router";
import { meRouter } from "./modules/me/me.router";
import { recordingContract } from "./modules/recording/recording.contract";
import { recordingRouter } from "./modules/recording/recording.router";
import { workspaceDirectoryRouter } from "./modules/workspace-directory/workspace-directory.router";

/** The shared contract, plus the recordings routes only this server has. */
const contract = oc.router({ ...apiContract, recording: recordingContract });

const impl = implement(contract).$context<{ headers: Headers }>();

export const appRouter = impl.router({
  me: meRouter,
  recording: recordingRouter,
  cloud: cloudRouter,
  workspaceDirectory: workspaceDirectoryRouter,
  flags: flagsRouter,
});

export type AppRouter = typeof appRouter;
