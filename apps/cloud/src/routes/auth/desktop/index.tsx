import { createFileRoute, getRouteApi } from "@tanstack/react-router";

import { DesktopSignInPage } from "@/components/desktop-auth/desktop-sign-in-page";
import {
  parseDesktopAuthIntent,
  parseDesktopAuthQuery,
  pickDesktopSearch,
  type DesktopAuthIntent,
  type DesktopAuthQuery,
} from "@/lib/desktop-auth";
import { parseOAuthErrorParam } from "@/lib/google-auth";

type DesktopSignInSearch = Partial<DesktopAuthQuery> & {
  intent?: DesktopAuthIntent;
  error?: string;
};

/**
 * Desktop sign-in through the browser. Unlike `/auth/login`, a signed-in visitor is not
 * redirected: they confirm which account the app should use.
 */
export const Route = createFileRoute("/auth/desktop/")({
  validateSearch: (search: Record<string, unknown>): DesktopSignInSearch => {
    const intent = parseDesktopAuthIntent(search.intent);
    const error = parseOAuthErrorParam(search.error);
    return {
      ...pickDesktopSearch(search),
      ...(intent ? { intent } : {}),
      ...(error ? { error } : {}),
    };
  },
  component: DesktopSignInRoute,
});

/** The layout owns the session: this match's own copy of it can arrive after the first render. */
const layout = getRouteApi("/auth");

function DesktopSignInRoute() {
  const { session } = layout.useRouteContext();
  const search = Route.useSearch();
  return (
    <DesktopSignInPage
      query={parseDesktopAuthQuery({ ...search })}
      session={session}
      intent={search.intent}
      oauthError={search.error}
    />
  );
}
