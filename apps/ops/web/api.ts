// Same-origin calls to the Worker. Cookies travel by default for a same-origin fetch, and the
// browser adds the Origin header on POST that Better Auth checks.

export type Operator = { email: string };

/** The session call failed. `email` is the Access identity when the Worker could read it. */
export class SessionError extends Error {
  constructor(
    readonly status: number,
    readonly email?: string,
    message = "",
  ) {
    super(`session failed (${status})`);
    this.name = "SessionError";
    this.detail = message;
  }

  readonly detail: string;
}

export async function openSession(): Promise<Operator> {
  let res: Response;
  try {
    res = await fetch("/api/auth/cf-access/session", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
      credentials: "same-origin",
    });
  } catch {
    throw new SessionError(0);
  }
  const body = (await res.json().catch(() => ({}))) as { email?: unknown; message?: unknown };
  const email = typeof body.email === "string" ? body.email : undefined;
  const message = typeof body.message === "string" ? body.message : "";
  if (!res.ok || !email) throw new SessionError(res.status, email, message);
  return { email };
}

/**
 * Ends the panel's session, then the Cloudflare Access one, which signs the person out of every app
 * behind the same Access account. The second step runs even when the first fails: without an Access
 * JWT the Worker refuses every operator request, so a leftover session cookie opens nothing.
 */
export async function signOut(): Promise<void> {
  try {
    await fetch("/api/auth/sign-out", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
      credentials: "same-origin",
    });
  } catch {
    // Offline: the navigation below shows the browser's own error.
  }
  location.assign("/cdn-cgi/access/logout");
}
