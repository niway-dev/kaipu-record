import { createFileRoute } from "@tanstack/react-router";

import { ResetPassword } from "@/components/auth/password-reset";

/** Where the reset link from the email lands: choose the new password. */
export const Route = createFileRoute("/auth/reset-password")({
  validateSearch: (search: Record<string, unknown>): { token?: string } =>
    typeof search.token === "string" ? { token: search.token } : {},
  component: ResetPasswordPage,
});

function ResetPasswordPage() {
  const { token } = Route.useSearch();
  return <ResetPassword token={token} />;
}
