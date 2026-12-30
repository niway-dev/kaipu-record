import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";

import { AppShell } from "@/components/shell/app-shell";
import { getSession } from "@/lib/get-session";

/**
 * Layout for the signed-in pages. A visitor with no session goes to sign-in and comes back to
 * where they were heading.
 */
export const Route = createFileRoute("/_app")({
  beforeLoad: async ({ location }) => {
    const session = await getSession();
    if (!session) {
      throw redirect({ href: `/auth/login?redirect=${encodeURIComponent(location.href)}` });
    }
    return { session };
  },
  component: AppLayout,
});

function AppLayout() {
  const { session } = Route.useRouteContext();
  return (
    <AppShell user={session.user}>
      <Outlet />
    </AppShell>
  );
}
