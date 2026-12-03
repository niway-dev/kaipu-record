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

/** The signed-in user's workspace directory (ADR 0072). Scoped by session, never by id alone. */
export const workspaceDirectoryContract = {
  list: oc
    .route({ method: "GET", path: "/workspace-directory" })
    .output(apiResponseSchema(z.object({ entries: z.array(directoryEntrySchema) }))),

  /** Create or replace: the "Show on my other machines" switch turning on. Idempotent. */
  put: oc
    .route({ method: "PUT", path: "/workspace-directory/{workspaceId}" })
    .input(z.object({ ...params, ...publishEntrySchema.shape }).strict())
    .output(apiResponseSchema(directoryEntrySchema)),

  /** Refresh an existing entry only: 404 when it does not exist, nothing is created. */
  patch: oc
    .route({ method: "PATCH", path: "/workspace-directory/{workspaceId}" })
    .input(z.object({ ...params, ...refreshEntrySchema.shape }).strict())
    .output(apiResponseSchema(directoryEntrySchema)),

  /** Switch off / "Remove from my account". Idempotent. */
  remove: oc
    .route({ method: "DELETE", path: "/workspace-directory/{workspaceId}" })
    .input(z.object(params))
    .output(deleted),

  /** Drop this installation's "seen on" line only. 404 when the entry does not exist. */
  removeSeenOn: oc
    .route({
      method: "DELETE",
      path: "/workspace-directory/{workspaceId}/seen-on/{installationId}",
    })
    .input(z.object({ ...params, installationId: installationIdSchema }))
    .output(apiResponseSchema(directoryEntrySchema)),
};
