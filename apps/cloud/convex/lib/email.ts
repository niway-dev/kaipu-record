/**
 * Transactional email. With `EMAIL_PROVIDER=none` there is no sender and the hooks only log.
 * A send hook never throws: an error that reaches the response would say the account exists.
 */
import { EmailSendError, EmailService, ResendEmailProvider } from "@kaipu/infra-email";
import { EMAIL_TEMPLATE_VALUES, type EmailLocale } from "@kaipu/infra-email";

import type { Env } from "./env";
import { logEvent } from "./events";

export function buildVerifyUrl(siteUrl: string, token: string): string {
  const callback = encodeURIComponent(`${siteUrl}/auth/email-verified`);
  return `${siteUrl}/api/auth/verify-email?token=${encodeURIComponent(token)}&callbackURL=${callback}`;
}

export function buildResetUrl(siteUrl: string, token: string): string {
  return `${siteUrl}/auth/reset-password?token=${encodeURIComponent(token)}`;
}

export function emailLocale(request: Request | undefined): EmailLocale {
  const header = request?.headers.get("accept-language") ?? "";
  return header.trim().toLowerCase().startsWith("es") ? "es" : "en";
}

type AuthEmail =
  | { template: "verify-email"; verifyUrl: string }
  | { template: "reset-password"; resetUrl: string };

export async function sendAuthEmail(
  env: Env,
  user: { id: string; email: string },
  locale: EmailLocale,
  message: AuthEmail,
): Promise<void> {
  const { template } = message;
  if (!env.email) {
    logEvent({ name: "auth.email.skipped", template, userId: user.id });
    return;
  }
  try {
    const service = new EmailService(
      new ResendEmailProvider(env.email.apiKey),
      env.email.from,
      env.email.replyTo ? { replyTo: env.email.replyTo } : {},
    );
    if (message.template === "verify-email") {
      await service.sendEmail(EMAIL_TEMPLATE_VALUES.VERIFY_EMAIL, user.email, {
        locale,
        verifyUrl: message.verifyUrl,
      });
    } else {
      await service.sendEmail(EMAIL_TEMPLATE_VALUES.RESET_PASSWORD, user.email, {
        locale,
        resetUrl: message.resetUrl,
      });
    }
    logEvent({ name: "auth.email.sent", template, userId: user.id });
  } catch (err) {
    logEvent({ name: "auth.email.failed", template, userId: user.id });
    // The provider's code says whether to fix the key, the sender or the pace. The human detail
    // stays out: it can quote the recipient.
    console.error("email provider refused the message", {
      template,
      code: err instanceof EmailSendError ? err.failure.code : "unknown",
    });
  }
}
