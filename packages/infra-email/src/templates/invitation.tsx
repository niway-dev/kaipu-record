import { Button, Heading, Hr, Section, Text } from "@react-email/components";

import type { EmailLocale } from "./i18n";
import { emailT } from "./i18n";
import { EmailLayout } from "./layout";

export interface InvitationData {
  /** The invited address: signing up with another one leaves the invitation unused. */
  email: string;
  signUpUrl: string;
}

const button = {
  backgroundColor: "#f6055c",
  borderRadius: "6px",
  color: "#ffffff",
  padding: "12px 20px",
  fontSize: "14px",
  textDecoration: "none",
} as const;

/** Nobody knows an invited person's language yet, so this email carries both. */
const LOCALES = ["en", "es"] as const satisfies readonly EmailLocale[];

const inBoth = (key: "inviteSubject" | "invitePreview", separator: string): string =>
  LOCALES.map((locale) => emailT(locale)(key)).join(separator);

export const invitationSubject = (): string => inBoth("inviteSubject", " / ");

export function InvitationEmail(data: InvitationData): React.JSX.Element {
  return (
    <EmailLayout locale="en" preview={inBoth("invitePreview", " ")}>
      {LOCALES.map((locale, index) => {
        const t = emailT(locale);
        return (
          <Section key={locale} lang={locale}>
            {index > 0 && <Hr style={{ margin: "24px 0", borderColor: "#e5e5e5" }} />}
            <Heading as="h1" style={{ fontSize: "20px", margin: "0 0 12px" }}>
              {t("inviteHeading")}
            </Heading>
            <Text style={{ fontSize: "14px", lineHeight: "22px" }}>
              {t("inviteBody", { email: data.email })}
            </Text>
            <Button href={data.signUpUrl} style={button}>
              {t("inviteButton")}
            </Button>
            <Text style={{ fontSize: "12px", color: "#8a8a8a" }}>{t("inviteIgnore")}</Text>
          </Section>
        );
      })}
      <Text style={{ fontSize: "12px", color: "#8a8a8a" }}>{data.signUpUrl}</Text>
    </EmailLayout>
  );
}
