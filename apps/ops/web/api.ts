export type Operator = { email: string };

export class SessionError extends Error {
  readonly detail: string;
  readonly code: string;

  constructor(
    readonly status: number,
    readonly email?: string,
    detail = "",
    code = "",
  ) {
    super(`session failed (${status})`);
    this.name = "SessionError";
    this.detail = detail;
    this.code = code;
  }
}

export function describeSessionFailure(error: unknown): { message: string; canSignOut: boolean } {
  if (error instanceof SessionError) {
    if (error.status === 403) {
      return {
        message: error.email
          ? `${error.email} is signed in through Access, but is not an operator of Kaipu ops.`
          : "This account is not an operator of Kaipu ops.",
        canSignOut: true,
      };
    }
    if (error.status === 401) {
      return {
        message: "Access did not identify you. Reload the page to try again.",
        canSignOut: false,
      };
    }
    if (error.status === 503) {
      if (error.code === "access_not_configured") {
        return {
          message: `Kaipu ops is not configured: ${error.detail || "the Worker settings are incomplete"}.`,
          canSignOut: false,
        };
      }
      return {
        message: `Kaipu ops is unavailable: ${error.detail || "try again shortly"}.`,
        canSignOut: false,
      };
    }
  }
  return { message: "Could not open a session. Reload the page to try again.", canSignOut: false };
}

export async function openSession(): Promise<Operator> {
  let res: Response;
  try {
    res = await fetch("/api/ops/session", { credentials: "same-origin" });
  } catch {
    throw new SessionError(0);
  }
  const body = (await res.json().catch(() => ({}))) as {
    email?: unknown;
    message?: unknown;
    code?: unknown;
    error?: unknown;
  };
  const email = typeof body.email === "string" ? body.email : undefined;
  const detail = typeof body.message === "string" ? body.message : "";
  const code =
    typeof body.code === "string" ? body.code : typeof body.error === "string" ? body.error : "";
  if (!res.ok || !email) throw new SessionError(res.status, email, detail, code);
  return { email };
}

export function signOut(): void {
  // Access owns the session now: see features/ops-panel.md.
  location.assign("/cdn-cgi/access/logout");
}
