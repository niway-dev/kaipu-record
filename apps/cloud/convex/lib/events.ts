/**
 * One JSON line per event, in the deployment logs.
 *
 * Every field here reaches the logs, so events carry ids and counts only. Never an email
 * address, a storage key, a signed URL, a token or a title.
 */
export type AuthEvent =
  | { name: "auth.link.unverified_credential_dropped"; userId: string }
  | { name: "auth.link.email_verified_by_google"; userId: string }
  | { name: "auth.link.refused"; userId: string; reason: string }
  | ({
      name: "auth.email.sent" | "auth.email.failed" | "auth.email.skipped";
      template: string;
    } & EmailRecipient);

/** Who an email is for: an account, or an invitation that has no account yet. */
export type EmailRecipient = { userId: string } | { invitationId: string };

export type UserEvent =
  | { name: "user.deleted"; userId: string; rows: number }
  | { name: "account.deletion.scheduled" | "account.deletion.restored"; userId: string }
  | { name: "account.deletion.failed"; userId: string; error: string };

export type CloudJob =
  | "sweep-expired-reservations"
  | "retry-pending-deletes"
  | "purge-account-objects"
  | "sweep-orphan-objects";

/** One line per run of a cleanup job: counts only, never a key or a provider message. */
export type CloudJobEvent =
  | { name: "cloud.job.skipped"; job: CloudJob; reason: "storage-not-configured" }
  | {
      name: "cloud.job.ran";
      job: CloudJob;
      more: boolean;
      [count: string]: string | number | boolean;
    }
  | { name: "cloud.job.failed"; job: CloudJob; error: string };

/** What the `/api/v1` cloud routes did, under the names the old server logs. */
export type CloudApiEvent =
  | {
      name: "cloud.intent.created";
      userId: string;
      assetId: string;
      revisionId: string;
      reservedBytes: number;
    }
  | { name: "cloud.intent.rejected"; userId: string; reason: string; missingBytes?: number }
  | { name: "cloud.confirm.ok"; userId: string; revisionId: string; sizeBytes: number }
  | { name: "cloud.confirm.failed"; userId: string; revisionId: string; reason: string }
  | { name: "cloud.cancel.deferred"; userId: string; revisionId: string; settlesAt: string }
  | { name: "cloud.delete.ok"; userId: string; assetId: string }
  | { name: "cloud.delete.deferred"; userId: string; assetId: string; settlesAt: string }
  | { name: "cloud.delete.failed"; userId: string; assetId: string; error: string }
  /** A request that ended in a 500, by the error's class only. */
  | { name: "api.failed"; error: string };

export function logEvent(event: AuthEvent | UserEvent | CloudJobEvent | CloudApiEvent): void {
  console.log(JSON.stringify({ ts: new Date().toISOString(), ...event }));
}
