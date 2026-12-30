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
  | { name: "auth.email.sent" | "auth.email.failed"; template: string; userId: string }
  | { name: "auth.email.skipped"; template: string; userId: string };

export type UserEvent = { name: "user.deleted"; userId: string; rows: number };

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

export function logEvent(event: AuthEvent | UserEvent | CloudJobEvent): void {
  console.log(JSON.stringify({ ts: new Date().toISOString(), ...event }));
}
