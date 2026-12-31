import { useState, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";

import { DeletionGate } from "@/components/account/deletion-gate";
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
    <AccountQueries key={session.user.id}>
      <AppShell user={session.user}>
        <DeletionGate>
          <Outlet />
        </DeletionGate>
      </AppShell>
    </AccountQueries>
  );
}

/**
 * The query cache of one account. It is made with the signed-in pages and dropped with them, so
 * what was read for one account is never shown to the next, however the first session ended.
 */
function AccountQueries({ children }: { children: ReactNode }) {
  const [client] = useState(() => new QueryClient());
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}
