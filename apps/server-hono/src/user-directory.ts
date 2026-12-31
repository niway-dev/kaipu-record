import { WorkerEntrypoint } from "cloudflare:workers";
import { createDatabaseClient } from "@kaipu/infra-db/client";
import { UserDirectoryRepository, type DirectoryUser } from "@kaipu/infra-db/repositories";
import { env } from "./env";

const SEARCH_LIMIT = 10;
/** Shorter text matches almost everyone and would list accounts nobody asked for. */
const SEARCH_MIN_LENGTH = 2;

/**
 * Read-only RPC for the ops Worker's `KAIPU_USERS` service binding, so an operator can pick the
 * people a flag is for. It has no `fetch`: it answers no HTTP request and adds no public route.
 * Ops checks who the operator is before it calls. See features/ops-panel.md.
 */
export class UserDirectory extends WorkerEntrypoint {
  private readonly users = new UserDirectoryRepository(createDatabaseClient(env.DATABASE_URL));

  async search(text: string): Promise<DirectoryUser[]> {
    const query = text.trim();
    return query.length < SEARCH_MIN_LENGTH ? [] : this.users.search(query, SEARCH_LIMIT);
  }

  async findByEmail(email: string): Promise<DirectoryUser | null> {
    return this.users.findByEmail(email.trim().toLowerCase());
  }

  async findByIds(ids: string[]): Promise<DirectoryUser[]> {
    return this.users.findByIds(ids);
  }
}
