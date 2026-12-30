/** The workspace directory routes. */
import { workspaceDirectoryContract } from "@kaipu/api-contract";
import { DirectoryLimitError } from "@kaipu/domain/schemas";
import { implement, ORPCError } from "@orpc/server";

import { ConvexWorkspaceDirectoryRepository } from "../workspaceDirectoryRepository";
import { authMiddleware, type ApiContext } from "./context";

const impl = implement(workspaceDirectoryContract).$context<ApiContext>();

const notFound = (): never => {
  throw new ORPCError("NOT_FOUND", { message: "Directory entry not found" });
};

export const workspaceDirectoryRouter = impl.router({
  list: impl.list.use(authMiddleware).handler(async ({ context }) => {
    const repo = new ConvexWorkspaceDirectoryRepository(context.ctx);
    return { data: { entries: await repo.list(context.userId) }, error: null };
  }),

  put: impl.put.use(authMiddleware).handler(async ({ input, context }) => {
    const repo = new ConvexWorkspaceDirectoryRepository(context.ctx);
    const { workspaceId, ...body } = input;
    try {
      return { data: await repo.upsert(context.userId, workspaceId, body), error: null };
    } catch (err) {
      if (err instanceof DirectoryLimitError) {
        throw new ORPCError("CONFLICT", { message: err.message });
      }
      throw err;
    }
  }),

  patch: impl.patch.use(authMiddleware).handler(async ({ input, context }) => {
    const repo = new ConvexWorkspaceDirectoryRepository(context.ctx);
    const { workspaceId, ...body } = input;
    const entry = await repo.update(context.userId, workspaceId, body);
    return entry ? { data: entry, error: null } : notFound();
  }),

  remove: impl.remove.use(authMiddleware).handler(async ({ input, context }) => {
    const repo = new ConvexWorkspaceDirectoryRepository(context.ctx);
    await repo.delete(context.userId, input.workspaceId);
    return { data: { status: true as const }, error: null };
  }),

  removeSeenOn: impl.removeSeenOn.use(authMiddleware).handler(async ({ input, context }) => {
    const repo = new ConvexWorkspaceDirectoryRepository(context.ctx);
    const entry = await repo.removeSeenOn(context.userId, input.workspaceId, input.installationId);
    return entry ? { data: entry, error: null } : notFound();
  }),
});
