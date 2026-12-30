import { createFileRoute, redirect } from "@tanstack/react-router";

import { AuthPanel } from "@/components/auth/auth-panel";
import {
  desktopAuthSearch,
  parseDesktopAuthQuery,
  pickDesktopSearch,
  type DesktopAuthQuery,
} from "@/lib/desktop-auth";
import { parseOAuthErrorParam } from "@/lib/google-auth";
import { resolvePostSignInPath } from "@/lib/post-sign-in";
import { safeRedirectPath } from "@/lib/safe-redirect";

type SignUpSearch = { redirect?: string; error?: string } & Partial<DesktopAuthQuery>;

/**
 * The "Create account" tab. It still accepts the desktop query: an older link from the desktop
 * sign-in page pointed here, and it keeps working, with its tabs leading back to `/auth/desktop`.
 */
export const Route = createFileRoute("/auth/signup")({
  component: SignUpPage,
  validateSearch: (search: Record<string, unknown>): SignUpSearch => {
    const target = safeRedirectPath(search.redirect);
    // `error` is where Better Auth sends a failed Google sign-up (errorCallbackURL).
    const error = parseOAuthErrorParam(search.error);
    return {
      ...(target ? { redirect: target } : {}),
      ...(error ? { error } : {}),
      ...pickDesktopSearch(search),
    };
  },
  beforeLoad: ({ context, search }) => {
    if (!context.session) return;
    const desktop = parseDesktopAuthQuery({ ...search });
    throw redirect({
      href: desktop ? `/auth/desktop${desktopAuthSearch(desktop)}` : resolvePostSignInPath(search),
    });
  },
});

function SignUpPage() {
  const search = Route.useSearch();
  const desktop = parseDesktopAuthQuery({ ...search }) ?? undefined;
  return (
    <AuthPanel
      mode="sign-up"
      redirectTo={search.redirect}
      desktop={desktop}
      oauthError={search.error}
    />
  );
}
