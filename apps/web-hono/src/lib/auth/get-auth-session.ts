import { createServerFn } from "@tanstack/react-start";
import { getRequestHeaders } from "@tanstack/react-start/server";
import { env } from "@/env/server";
import { cloudProxy } from "@/lib/cloud-proxy";

/** As much of Better Auth's answer as this website reads: whether there is one. */
type AuthSession = { user: { id: string } };

export const getAuthSession = createServerFn({ method: "GET" }).handler(
  async (): Promise<AuthSession | null> => {
    const headers = getRequestHeaders();
    const cookie = headers.get("cookie");

    if (!cookie) return null;

    // Through the same proxy as the browser's requests, with the visitor's address: without it
    // Kaipu Cloud would count and record every one of these checks as the Worker's.
    const address = headers.get("cf-connecting-ip");

    try {
      const response = await cloudProxy(
        new Request(new URL("/api/auth/get-session", env.KAIPU_API_URL), {
          headers: { cookie, ...(address ? { "cf-connecting-ip": address } : {}) },
        }),
      );

      if (!response.ok) return null;

      return (await response.json()) as AuthSession | null;
    } catch (error) {
      console.error("[auth] Failed to get session:", error);
      return null;
    }
  },
);
