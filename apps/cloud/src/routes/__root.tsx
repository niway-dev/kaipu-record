import { createRootRoute, Outlet } from "@tanstack/react-router";

import { NotFound } from "@/components/app/not-found";
import { AuthShell } from "@/components/auth/auth-shell";

export const Route = createRootRoute({
  component: Outlet,
  notFoundComponent: () => (
    <AuthShell>
      <NotFound />
    </AuthShell>
  ),
});
