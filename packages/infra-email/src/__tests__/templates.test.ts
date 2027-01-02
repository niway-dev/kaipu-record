import { render } from "@react-email/render";
import { describe, expect, it } from "vitest";

import { EMAIL_TEMPLATE_VALUES, EmailTemplateMap } from "../templates/index";

describe("email templates", () => {
  it("renders the verification email in both locales with the link", async () => {
    for (const locale of ["en", "es"] as const) {
      const entry = EmailTemplateMap[EMAIL_TEMPLATE_VALUES.VERIFY_EMAIL];
      const data = { locale, verifyUrl: "https://kaipu.app/api/auth/verify-email?token=abc" };
      expect(entry.subject(data)).toBeTruthy();
      const html = await render(entry.component(data));
      const text = await render(entry.component(data), { plainText: true });
      expect(html).toContain("https://kaipu.app/api/auth/verify-email?token=abc");
      expect(text).toContain("https://kaipu.app/api/auth/verify-email?token=abc");
    }
  });

  it("renders the reset email with the one-hour link", async () => {
    const entry = EmailTemplateMap[EMAIL_TEMPLATE_VALUES.RESET_PASSWORD];
    const data = {
      locale: "en" as const,
      resetUrl: "https://kaipu.app/auth/reset-password?token=xyz",
    };
    const html = await render(entry.component(data));
    expect(html).toContain("https://kaipu.app/auth/reset-password?token=xyz");
    expect(entry.subject(data)).toContain("password");
  });

  it("renders the invitation in both languages at once", async () => {
    const entry = EmailTemplateMap[EMAIL_TEMPLATE_VALUES.INVITATION];
    const data = { email: "new@example.com", signUpUrl: "https://kaipu.app/auth/signup" };
    expect(entry.subject(data)).toBe("You're invited to Kaipu / Te invitaron a Kaipu");
    const html = await render(entry.component(data));
    expect(html.match(/href="https:\/\/kaipu\.app\/auth\/signup"/g)).toHaveLength(2);
    expect(html).toContain('lang="es"');
  });

  it("renders the expansion-approved email with the capacity", async () => {
    const entry = EmailTemplateMap[EMAIL_TEMPLATE_VALUES.EXPANSION_APPROVED];
    const data = { locale: "es" as const, capacityLabel: "1 GB", openUrl: "https://kaipu.app" };
    expect(entry.subject(data)).toContain("1 GB");
    const html = await render(entry.component(data));
    expect(html).toContain("1 GB");
  });
});
