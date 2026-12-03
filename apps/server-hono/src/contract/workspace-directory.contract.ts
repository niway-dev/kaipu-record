import {
  directoryEntrySchema,
  installationIdSchema,
  publishEntrySchema,
  refreshEntrySchema,
  workspaceIdSchema,
} from "@kaipu/domain/schemas";
import { oc } from "@orpc/contract";
import { z } from "zod";
import { apiResponseSchema } from "./shared.contract";

const params = { workspaceId: workspaceIdSchema };
const deleted = apiResponseSchema(z.object({ status: z.literal(true) }));

export const workspaceDirectoryContract = {
  list: oc
    .route({ method: "GET", path: "/workspace-directory" })
    .output(apiResponseSchema(z.object({ entries: z.array(directoryEntrySchema) }))),

  put: oc
    .route({ method: "PUT", path: "/workspace-directory/{workspaceId}" })
    .input(z.object({ ...params, ...publishEntrySchema.shape }).strict())
    .output(apiResponseSchema(directoryEntrySchema)),

  patch: oc
    .route({ method: "PATCH", path: "/workspace-directory/{workspaceId}" })
    .input(z.object({ ...params, ...refreshEntrySchema.shape }).strict())
    .output(apiResponseSchema(directoryEntrySchema)),

  remove: oc
    .route({ method: "DELETE", path: "/workspace-directory/{workspaceId}" })
    .input(z.object(params))
    .output(deleted),

  removeSeenOn: oc
    .route({
      method: "DELETE",
      path: "/workspace-directory/{workspaceId}/seen-on/{installationId}",
    })
    .input(z.object({ ...params, installationId: installationIdSchema }))
    .output(apiResponseSchema(directoryEntrySchema)),
};
