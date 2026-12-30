import { createFileRoute, Outlet } from "@tanstack/react-router";

import { AuthShell } from "@/components/auth/auth-shell";
import { getSession } from "@/lib/get-session";

/**
 * Layout for every `/auth/*` page. It owns the session, so the sign-in and sign-up routes can
 * redirect a signed-in visitor and the desktop pages can show the account. It draws the sign-in
 * shell: brand panel, language and theme switches.
 */
export const Route = createFileRoute("/auth")({
  beforeLoad: async () => ({ session: await getSession() }),
  component: () => (
    <AuthShell>
      <Outlet />
    </AuthShell>
  ),
});
