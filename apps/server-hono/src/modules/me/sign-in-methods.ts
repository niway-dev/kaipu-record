import { credentialDroppedNoticeId } from "../../lib/account-linking";

/** The slice of Better Auth's internal adapter the notices route needs; a fake in tests. */
export interface NoticeStore {
  /** Reads and deletes in one race-safe step; null when there is nothing (or it expired). */
  consumeVerificationValue(identifier: string): Promise<{ id: string } | null | undefined>;
}

/** Q3: reads the one-time notices for this user and clears them in the same call. */
export async function takeNoticesFor(
  store: NoticeStore,
  userId: string,
): Promise<{ data: { credentialDropped: boolean }; error: null }> {
  const notice = await store.consumeVerificationValue(credentialDroppedNoticeId(userId));
  return { data: { credentialDropped: Boolean(notice) }, error: null };
}
