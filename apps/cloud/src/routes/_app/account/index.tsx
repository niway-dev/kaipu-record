import { createFileRoute, getRouteApi } from "@tanstack/react-router";

import { AccountPage } from "@/components/account/account-page";
import { parseOAuthErrorParam } from "@/lib/google-auth";

export const Route = createFileRoute("/_app/account/")({
  component: AccountRoute,
  // `error` is where Better Auth sends a failed "Connect Google" (errorCallbackURL).
  validateSearch: (search: Record<string, unknown>): { error?: string } => {
    const error = parseOAuthErrorParam(search.error);
    return error ? { error } : {};
  },
});

/** The layout owns the session: this match's own copy of it can arrive after the first render. */
const layout = getRouteApi("/_app");

function AccountRoute() {
  const { session } = layout.useRouteContext();
  const { error } = Route.useSearch();
  return <AccountPage user={session.user} oauthError={error} />;
}
