import { createFileRoute, redirect } from "@tanstack/react-router";

import { AuthPanel } from "@/components/auth/auth-panel";
import { parseOAuthErrorParam } from "@/lib/google-auth";
import { resolvePostSignInPath } from "@/lib/post-sign-in";
import { safeRedirectPath } from "@/lib/safe-redirect";

/** The "Sign in" tab. A visitor who is already signed in goes where they were heading. */
export const Route = createFileRoute("/auth/login")({
  component: LoginPage,
  validateSearch: (
    search: Record<string, unknown>,
  ): { redirect?: string; error?: string; reset?: string } => {
    const target = safeRedirectPath(search.redirect);
    // `error` is where Better Auth sends a failed Google sign-in (errorCallbackURL).
    const error = parseOAuthErrorParam(search.error);
    return {
      ...(target ? { redirect: target } : {}),
      ...(error ? { error } : {}),
      ...(search.reset === "1" ? { reset: "1" } : {}),
    };
  },
  beforeLoad: ({ context, search }) => {
    if (context.session) throw redirect({ href: resolvePostSignInPath(search) });
  },
});

function LoginPage() {
  const { redirect: redirectTo, error, reset } = Route.useSearch();
  return (
    <AuthPanel
      mode="sign-in"
      redirectTo={redirectTo}
      oauthError={error}
      passwordUpdated={reset === "1"}
    />
  );
}
