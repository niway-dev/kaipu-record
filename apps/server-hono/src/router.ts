import { implement } from "@orpc/server";
import { contract } from "./contract";
import { cloudRouter } from "./modules/cloud/cloud.router";
import { flagsRouter } from "./modules/flags/flags.router";
import { meRouter } from "./modules/me/me.router";
import { recordingRouter } from "./modules/recording/recording.router";
import { workspaceDirectoryRouter } from "./modules/workspace-directory/workspace-directory.router";

const impl = implement(contract).$context<{ headers: Headers }>();

export const appRouter = impl.router({
  me: meRouter,
  recording: recordingRouter,
  cloud: cloudRouter,
  workspaceDirectory: workspaceDirectoryRouter,
  flags: flagsRouter,
});

export type AppRouter = typeof appRouter;
