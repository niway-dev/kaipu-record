/**
 * Transactional email. With `EMAIL_PROVIDER=none` there is no sender and the hooks only log.
 * A send hook never throws: an error that reaches the response would say the account exists.
 */
import { EmailSendError, EmailService, ResendEmailProvider } from "@kaipu/infra-email";
import { EMAIL_TEMPLATE_VALUES, type EmailLocale } from "@kaipu/infra-email";

import type { Env } from "./env";
import { logEvent, type EmailRecipient } from "./events";

export function buildVerifyUrl(siteUrl: string, token: string): string {
  const callback = encodeURIComponent(`${siteUrl}/auth/email-verified`);
  return `${siteUrl}/api/auth/verify-email?token=${encodeURIComponent(token)}&callbackURL=${callback}`;
}

export function buildResetUrl(siteUrl: string, token: string): string {
  return `${siteUrl}/auth/reset-password?token=${encodeURIComponent(token)}`;
}

export const buildSignUpUrl = (siteUrl: string): string => `${siteUrl}/auth/signup`;

export function emailLocale(request: Request | undefined): EmailLocale {
  const header = request?.headers.get("accept-language") ?? "";
  return header.trim().toLowerCase().startsWith("es") ? "es" : "en";
}

type AuthEmail =
  | { template: "verify-email"; verifyUrl: string }
  | { template: "reset-password"; resetUrl: string };

type AccountEmail =
  | { template: "account-deletion-scheduled"; scheduledAt: number; signInUrl: string }
  | { template: "account-deleted" };

/** "17 October 2026" / "17 de octubre de 2026", in UTC so every reader gets the same day. */
function dateLabel(at: number, locale: EmailLocale): string {
  return new Intl.DateTimeFormat(locale === "es" ? "es" : "en-GB", {
    dateStyle: "long",
    timeZone: "UTC",
  }).format(at);
}

/** Like the auth emails: a failure is logged and never reaches the caller. */
export async function sendAccountEmail(
  env: Env,
  user: { id: string; email: string },
  locale: EmailLocale,
  message: AccountEmail,
): Promise<void> {
  await deliver(env, { userId: user.id }, message.template, (service) =>
    message.template === "account-deleted"
      ? service.sendEmail(EMAIL_TEMPLATE_VALUES.ACCOUNT_DELETED, user.email, { locale })
      : service.sendEmail(EMAIL_TEMPLATE_VALUES.ACCOUNT_DELETION_SCHEDULED, user.email, {
          locale,
          dateLabel: dateLabel(message.scheduledAt, locale),
          signInUrl: message.signInUrl,
        }),
  );
}

export async function sendAuthEmail(
  env: Env,
  user: { id: string; email: string },
  locale: EmailLocale,
  message: AuthEmail,
): Promise<void> {
  await deliver(env, { userId: user.id }, message.template, (service) =>
    message.template === "verify-email"
      ? service.sendEmail(EMAIL_TEMPLATE_VALUES.VERIFY_EMAIL, user.email, {
          locale,
          verifyUrl: message.verifyUrl,
        })
      : service.sendEmail(EMAIL_TEMPLATE_VALUES.RESET_PASSWORD, user.email, {
          locale,
          resetUrl: message.resetUrl,
        }),
  );
}

/**
 * Carries every language at once: an invited person has chosen none yet. Answers the provider's
 * code when it refused, so the caller can try again.
 */
export function sendInvitationEmail(
  env: Env,
  invitation: { id: string; email: string },
): Promise<string | null> {
  return deliver(env, { invitationId: invitation.id }, "invitation", (service) =>
    service.sendEmail(EMAIL_TEMPLATE_VALUES.INVITATION, invitation.email, {
      email: invitation.email,
      signUpUrl: buildSignUpUrl(env.siteUrl),
    }),
  );
}

async function deliver(
  env: Env,
  recipient: EmailRecipient,
  template: string,
  send: (service: EmailService) => Promise<unknown>,
): Promise<string | null> {
  if (!env.email) {
    logEvent({ name: "auth.email.skipped", template, ...recipient });
    return null;
  }
  try {
    const service = new EmailService(
      new ResendEmailProvider(env.email.apiKey),
      env.email.from,
      env.email.replyTo ? { replyTo: env.email.replyTo } : {},
    );
    await send(service);
    logEvent({ name: "auth.email.sent", template, ...recipient });
    return null;
  } catch (err) {
    logEvent({ name: "auth.email.failed", template, ...recipient });
    // The provider's code says whether to fix the key, the sender or the pace. The human detail
    // stays out: it can quote the recipient.
    const code = err instanceof EmailSendError ? err.failure.code : "unknown";
    console.error("email provider refused the message", { template, code });
    return code;
  }
}
