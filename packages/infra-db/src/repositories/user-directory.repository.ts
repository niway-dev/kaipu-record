import { asc, eq, ilike, inArray, or } from "drizzle-orm";
import type { DatabaseClient } from "../client";
import { userTable } from "../schema/auth";

/** What the ops panel may see of an account: enough to recognise a person, nothing else. */
export type DirectoryUser = { id: string; email: string; name: string };

const columns = { id: userTable.id, email: userTable.email, name: userTable.name };

export class UserDirectoryRepository {
  constructor(private db: DatabaseClient) {}

  async findByIds(ids: string[]): Promise<DirectoryUser[]> {
    if (ids.length === 0) return [];
    return this.db.select(columns).from(userTable).where(inArray(userTable.id, ids));
  }

  async findByEmail(email: string): Promise<DirectoryUser | null> {
    const [row] = await this.db
      .select(columns)
      .from(userTable)
      .where(eq(userTable.email, email))
      .limit(1);
    return row ?? null;
  }

  /** People whose email or name contains `text`, whatever its case. `%` and `_` match themselves. */
  async search(text: string, limit: number): Promise<DirectoryUser[]> {
    const pattern = `%${text.replace(/[\\%_]/g, "\\$&")}%`;
    return this.db
      .select(columns)
      .from(userTable)
      .where(or(ilike(userTable.email, pattern), ilike(userTable.name, pattern)))
      .orderBy(asc(userTable.email))
      .limit(limit);
  }
}
