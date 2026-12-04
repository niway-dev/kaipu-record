import { DirectoryLimitError } from "@kaipu/domain/schemas";
import { createDatabaseClient } from "@kaipu/infra-db/client";
import { WorkspaceDirectoryRepository } from "@kaipu/infra-db/repositories";
import { implement, ORPCError } from "@orpc/server";
import { workspaceDirectoryContract } from "../../contract/workspace-directory.contract";
import { env } from "../../env";
import { authMiddleware } from "../../middleware/auth";

const repo = new WorkspaceDirectoryRepository(createDatabaseClient(env.DATABASE_URL));

const impl = implement(workspaceDirectoryContract).$context<{ headers: Headers }>();

const notFound = (): never => {
  throw new ORPCError("NOT_FOUND", { message: "Directory entry not found" });
};

// Where the flag is checked and how calls are scoped:
// apps/documentation/src/content/docs/backend/workspace-directory-api.md
export const workspaceDirectoryRouter = impl.router({
  list: impl.list.use(authMiddleware).handler(async ({ context }) => ({
    data: { entries: await repo.list(context.user.id) },
    error: null,
  })),

  put: impl.put.use(authMiddleware).handler(async ({ input, context }) => {
    const { workspaceId, ...body } = input;
    try {
      return {
        data: await repo.upsert(context.user.id, workspaceId, body, new Date()),
        error: null,
      };
    } catch (err) {
      if (err instanceof DirectoryLimitError) {
        throw new ORPCError("CONFLICT", { message: err.message });
      }
      throw err;
    }
  }),

  patch: impl.patch.use(authMiddleware).handler(async ({ input, context }) => {
    const { workspaceId, ...body } = input;
    const entry = await repo.update(context.user.id, workspaceId, body, new Date());
    return entry ? { data: entry, error: null } : notFound();
  }),

  remove: impl.remove.use(authMiddleware).handler(async ({ input, context }) => {
    await repo.delete(context.user.id, input.workspaceId);
    return { data: { status: true as const }, error: null };
  }),

  removeSeenOn: impl.removeSeenOn.use(authMiddleware).handler(async ({ input, context }) => {
    const entry = await repo.removeSeenOn(
      context.user.id,
      input.workspaceId,
      input.installationId,
      new Date(),
    );
    return entry ? { data: entry, error: null } : notFound();
  }),
});
