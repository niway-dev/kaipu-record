/**
 * Email and password, typed in the app. The main process posts them to the server's auth routes;
 * the renderer only ever hears whether it worked, never the token.
 *
 * The password goes into one request body and nowhere else: not stored, not logged, and no error
 * made here repeats what was sent.
 */
import type { AuthError, EmailCredentials } from "@shared/types/auth";
import {
  DESKTOP_APP_ORIGIN,
  sessionTokenFromSetCookie,
  type AuthClientConfig,
  type SignInResult,
} from "./auth-client";

/** What the server's refusal means for the person. */
function refusal(status: number, code: string | undefined): AuthError {
  if (status === 429) return { kind: "throttled" };
  switch (code) {
    case "SIGNUP_NOT_ALLOWED":
      return { kind: "signup-not-allowed" };
    case "PASSWORD_TOO_SHORT":
      return { kind: "password-too-short" };
    case "INVALID_EMAIL":
      return { kind: "invalid-email" };
    case "USER_ALREADY_EXISTS":
    case "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL":
      return { kind: "account-exists" };
  }
  // One answer for a wrong address and a wrong password, as the server gives.
  if (status === 401) return { kind: "invalid-credentials" };
  return { kind: "server" };
}

/** Sign in, or create the account and sign in. Throws an {@link AuthError}-shaped object. */
export async function signInWithEmail(
  config: AuthClientConfig,
  credentials: EmailCredentials,
): Promise<SignInResult> {
  const { intent, email, password } = credentials;
  let res: Response;
  try {
    res = await fetch(`${config.serverUrl}/api/auth/${intent}/email`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: DESKTOP_APP_ORIGIN },
      body: JSON.stringify(
        credentials.intent === "sign-up"
          ? { email, password, name: credentials.name }
          : { email, password },
      ),
      // A redirect would send the password somewhere this build does not name.
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw { kind: "network" } satisfies AuthError;
  }

  const body = (await res.json().catch(() => null)) as {
    code?: string;
    user?: { id: string; email: string; name: string };
  } | null;
  if (!res.ok) throw refusal(res.status, body?.code);

  const token =
    res.headers.get("set-auth-token") ?? sessionTokenFromSetCookie(res.headers.get("set-cookie"));
  if (!token || !body?.user) throw { kind: "server" } satisfies AuthError;
  return { token, userId: body.user.id, email: body.user.email, name: body.user.name };
}
