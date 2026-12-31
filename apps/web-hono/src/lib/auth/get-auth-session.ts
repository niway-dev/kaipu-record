import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { cloudProxy } from "@/lib/cloud-proxy";

type AuthSession = { user: { id: string } };

export const getAuthSession = createServerFn({ method: "GET" }).handler(
  async (): Promise<AuthSession | null> => {
    const { url, headers } = getRequest();
    const cookie = headers.get("cookie");

    if (!cookie) return null;

    const address = headers.get("cf-connecting-ip");

    try {
      const response = await cloudProxy(
        new Request(new URL("/api/auth/get-session", url), {
          headers: { cookie, ...(address ? { "cf-connecting-ip": address } : {}) },
        }),
      );

      if (!response.ok) return null;

      // The answer carries the session token, and this value reaches the browser.
      const session = (await response.json()) as AuthSession | null;
      return session && { user: { id: session.user.id } };
    } catch (error) {
      console.error("[auth] Failed to get session:", error);
      return null;
    }
  },
);
