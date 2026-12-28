import { createServerFn } from "@tanstack/react-start";
import { getRequestHeaders } from "@tanstack/react-start/server";
import { apiFetch } from "../lib/backend.server";
import { API_URL } from "../lib/proxy.server";

export type OperatorSession = { name: string; email: string } | null;

// Only chooses between the form and the panel; the API enforces access on every call.
export const getOperatorSession = createServerFn({ method: "GET" }).handler(
  async (): Promise<OperatorSession> => {
    const cookie = getRequestHeaders().get("cookie");
    if (!cookie) return null;
    const response = await apiFetch(`${API_URL}/api/auth/get-session?disableCookieCache=true`, {
      headers: { cookie },
    });
    if (!response.ok) throw new Error("Authentication service unavailable.");
    const session = (await response.json()) as {
      user?: { name?: string; email?: string };
    } | null;
    const user = session?.user;
    if (!user?.email) return null;
    return { name: user.name ?? "", email: user.email };
  },
);
