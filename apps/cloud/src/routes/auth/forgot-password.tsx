import { createFileRoute } from "@tanstack/react-router";

import { ForgotPassword } from "@/components/auth/password-reset";

/** The design's "Reset your password" view. The reset itself stays a link sent by email. */
export const Route = createFileRoute("/auth/forgot-password")({
  component: ForgotPassword,
});
