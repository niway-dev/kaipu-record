import { createFileRoute } from "@tanstack/react-router";

import { EmailVerified } from "@/components/auth/email-verified";

/** Where the verification link from the email lands (`buildVerifyUrl` on the server). */
export const Route = createFileRoute("/auth/email-verified")({
  validateSearch: (search: Record<string, unknown>): { error?: string } =>
    typeof search.error === "string" ? { error: search.error } : {},
  component: EmailVerifiedPage,
});

function EmailVerifiedPage() {
  const { error } = Route.useSearch();
  return <EmailVerified error={error} />;
}
