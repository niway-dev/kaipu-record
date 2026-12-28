import { UPLOAD_TICKET_WINDOW_SECONDS } from "@kaipu/domain/constants";
import type { ICloudPurgeRepository, PurgeJob } from "@kaipu/domain/repositories";
import { and, eq, isNull, lt, lte, notExists, sql } from "drizzle-orm";
import type { DatabaseClient } from "../client";
import { userTable } from "../schema/auth";
import { cloudPurgeTable } from "../schema/cloud";

export class CloudPurgeRepository implements ICloudPurgeRepository {
  constructor(private db: DatabaseClient) {}

  async enqueue(userId: string): Promise<void> {
    await this.db.insert(cloudPurgeTable).values({ userId });
  }

  async nextPending(limit: number, maxAttempts: number, now: Date): Promise<PurgeJob[]> {
    const cutoff = new Date(now.getTime() - UPLOAD_TICKET_WINDOW_SECONDS * 1000);
    const rows = await this.db
      .select()
      .from(cloudPurgeTable)
      .where(
        and(
          isNull(cloudPurgeTable.doneAt),
          lt(cloudPurgeTable.attempts, maxAttempts),
          lte(cloudPurgeTable.createdAt, cutoff),
          notExists(
            this.db
              .select({ one: sql`1` })
              .from(userTable)
              .where(eq(userTable.id, cloudPurgeTable.userId)),
          ),
        ),
      )
      .orderBy(cloudPurgeTable.createdAt)
      .limit(limit);
    return rows.map((r) => ({
      id: r.id,
      userId: r.userId,
      attempts: r.attempts,
      createdAt: r.createdAt,
    }));
  }

  async markAttempt(id: string, error: string | null): Promise<void> {
    await this.db
      .update(cloudPurgeTable)
      .set({ attempts: sql`${cloudPurgeTable.attempts} + 1`, lastError: error })
      .where(eq(cloudPurgeTable.id, id));
  }

  async markDone(id: string): Promise<void> {
    await this.db
      .update(cloudPurgeTable)
      .set({ doneAt: new Date() })
      .where(eq(cloudPurgeTable.id, id));
  }
}
