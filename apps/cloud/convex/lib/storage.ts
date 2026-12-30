/** The bucket, over R2's S3 API. */
import { ticketWindowClosed } from "@kaipu/application";
import { UPLOAD_TICKET_TTL_SECONDS } from "@kaipu/domain/constants";
import type { IStorageService } from "@kaipu/domain/services";
import { createR2Storage, type R2Storage } from "@kaipu/infra-storage";

import { getStorageEnv } from "./env";

/** Null when the deployment has no bucket variables: uploads are unavailable there. */
export function getStorage(): R2Storage | null {
  const env = getStorageEnv();
  return env ? createR2Storage(env) : null;
}

/**
 * `storage` with a listing that leaves out recent objects, for the job that deletes what no
 * revision names. An object stays out until the ticket window that could have written it, plus
 * its grace, is closed; so does an object the listing gives no upload time for.
 */
export function withoutRecentObjects(storage: R2Storage, now: Date): IStorageService {
  return {
    ...storage,
    async listObjectKeys(prefix, cursor) {
      const page = await storage.listObjects(prefix, cursor);
      const settled = page.objects.filter(
        ({ lastModified }) =>
          lastModified !== null &&
          ticketWindowClosed(
            new Date(lastModified.getTime() + UPLOAD_TICKET_TTL_SECONDS * 1000),
            now,
          ),
      );
      return { keys: settled.map((object) => object.key), nextCursor: page.nextCursor };
    },
  };
}
