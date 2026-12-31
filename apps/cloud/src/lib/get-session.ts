import { authClient } from "./auth-client";
import type { AuthSession } from "./types";

/** The signed-in account, or null. A failed request reads as signed out: the forms report it. */
export async function getSession(): Promise<AuthSession | null> {
  const result = await authClient.getSession().catch(() => null);
  return (result?.data as AuthSession | null | undefined) ?? null;
}
