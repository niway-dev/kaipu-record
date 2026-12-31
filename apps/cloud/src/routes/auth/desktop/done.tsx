import { createFileRoute, getRouteApi } from "@tanstack/react-router";

import { DesktopDonePage } from "@/components/desktop-auth/desktop-done-page";
import {
  CHECK_EMAIL_PARAM,
  parseCheckEmail,
  parseDesktopAuthQuery,
  pickDesktopSearch,
  type DesktopAuthQuery,
} from "@/lib/desktop-auth";

type DoneSearch = Partial<DesktopAuthQuery> & { check_email?: "1" };

/**
 * Where every desktop sign-in lands. The code travels in a cookie, not in this URL; the desktop
 * query says where the app listens. `check_email=1` comes from an email sign-up.
 */
export const Route = createFileRoute("/auth/desktop/done")({
  validateSearch: (search: Record<string, unknown>): DoneSearch => ({
    ...pickDesktopSearch(search),
    ...(parseCheckEmail(search[CHECK_EMAIL_PARAM]) ? { check_email: "1" as const } : {}),
  }),
  component: DesktopDoneRoute,
});

/** The layout owns the session: this match's own copy of it can arrive after the first render. */
const layout = getRouteApi("/auth");

function DesktopDoneRoute() {
  const { session } = layout.useRouteContext();
  const search = Route.useSearch();
  return (
    <DesktopDonePage
      query={parseDesktopAuthQuery({ ...search })}
      session={session}
      checkEmail={search.check_email === "1"}
    />
  );
}
