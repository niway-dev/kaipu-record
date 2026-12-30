import { createRootRoute, Outlet } from "@tanstack/react-router";

import { AuthShell } from "@/components/auth/auth-shell";
import { NotFound } from "@/components/app/not-found";

/** Every page so far draws in the sign-in shell: brand panel, language and theme switches. */
export const Route = createRootRoute({
  component: () => (
    <AuthShell>
      <Outlet />
    </AuthShell>
  ),
  notFoundComponent: NotFound,
});
