/**
 * The real app in process: `convex-test` runs `http.ts`, `auth.ts` and the Better Auth component.
 * The only fakes are the two network services, Google's token endpoint and Resend's send endpoint.
 */
/// <reference types="vite/client" />
import { register as registerBetterAuth } from "@convex-dev/better-auth/test";
import { convexTest } from "convex-test";
import { register as registerAdminKit } from "niway-admin-kit-convex/test";
import { afterEach, beforeEach, expect, vi } from "vitest";

import { components } from "../convex/_generated/api";
import schema from "../convex/schema";

const modules = import.meta.glob("../convex/**/*.{ts,js}");

export const SITE = "https://kaipu.test";
export const PASSWORD = "a-long-password-1";

export const BASE_ENV = {
  CONVEX_SITE_URL: SITE,
  BETTER_AUTH_SECRET: "test-secret-test-secret-test-secret-0123",
  SIGNUP_MODE: "open",
};
export const GOOGLE_ENV = { GOOGLE_CLIENT_ID: "test-id", GOOGLE_CLIENT_SECRET: "test-secret" };
export const EMAIL_ENV = {
  EMAIL_PROVIDER: "resend",
  RESEND_API_KEY: "re_test_key",
  AUTH_EMAIL_FROM: "Kaipu <no-reply@example.test>",
};

export interface SentEmail {
  to: string;
  subject: string;
  text: string;
}

export interface Google {
  sub: string;
  email: string;
  email_verified: boolean;
  name: string;
}

export const network = {
  /** Identity the fake token endpoint returns for the next callback. */
  google: { sub: "g", email: "g@example.com", email_verified: true, name: "G" } as Google,
  emails: [] as SentEmail[],
  emailFails: false,
  /** How many of the next sends Resend refuses for going too fast. */
  emailRateLimited: 0,
  logs: [] as string[],
};

export const fakeIdToken = (claims: object): string => {
  const b64 = (value: object) =>
    btoa(JSON.stringify(value)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return `${b64({ alg: "RS256", kid: "test" })}.${b64(claims)}.not-a-signature`;
};

export function setupTestDeployment(env: Record<string, string> = {}) {
  beforeEach(() => {
    network.emails = [];
    network.emailFails = false;
    network.emailRateLimited = 0;
    network.logs = [];
    // Vitest sets `TEST`, which turns Better Auth's origin checks off just as NODE_ENV=test does.
    for (const [name, value] of Object.entries({ TEST: "", ...BASE_ENV, ...env })) {
      vi.stubEnv(name, value);
    }
    for (const method of ["log", "warn", "error", "info"] as const) {
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
        network.logs.push(args.map((arg) => String(arg)).join(" "));
      });
    }
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.startsWith("https://oauth2.googleapis.com/token")) {
        return Response.json({
          access_token: "fake-access-token",
          token_type: "Bearer",
          expires_in: 3600,
          scope: "openid email profile",
          id_token: fakeIdToken(network.google),
        });
      }
      if (url === "https://api.resend.com/emails") {
        if (network.emailRateLimited > 0) {
          network.emailRateLimited--;
          return Response.json(
            { name: "rate_limit_exceeded", message: "too many requests", statusCode: 429 },
            { status: 429 },
          );
        }
        if (network.emailFails) {
          return Response.json(
            { name: "invalid_from_address", message: "refused", statusCode: 422 },
            { status: 422 },
          );
        }
        const body = JSON.parse(String(init?.body)) as SentEmail & { to: string | string[] };
        network.emails.push({ to: String(body.to), subject: body.subject, text: body.text });
        return Response.json({ id: `email-${network.emails.length}` });
      }
      throw new Error(`unexpected network call in a test: ${url}`);
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
}

export function deployment() {
  const t = convexTest(schema, modules);
  registerBetterAuth(t);
  registerAdminKit(t);
  return t;
}
export type Deployment = ReturnType<typeof deployment>;

export interface CallOptions {
  body?: object;
  method?: string;
  /** `null` sends no Origin header. */
  origin?: string | null;
  headers?: Record<string, string>;
}

/** A browser: keeps cookies, sends an Origin, has one address. */
export function browser(t: Deployment, ip = "203.0.113.10") {
  const jar = new Map<string, string>();
  const cookie = () => [...jar].map(([name, value]) => `${name}=${value}`).join("; ");

  async function call(path: string, options: CallOptions = {}): Promise<Response> {
    const origin = options.origin === undefined ? SITE : options.origin;
    const headers: Record<string, string> = {
      "content-type": "application/json",
      "x-forwarded-for": ip,
      ...(origin === null ? {} : { origin }),
      ...(jar.size > 0 ? { cookie: cookie() } : {}),
      ...options.headers,
    };
    const response = await t.fetch(`/api/auth${path}`, {
      method: options.method ?? (options.body ? "POST" : "GET"),
      headers,
      ...(options.body ? { body: JSON.stringify(options.body) } : {}),
    });
    for (const raw of response.headers.getSetCookie()) {
      const pair = raw.split(";")[0]!;
      const index = pair.indexOf("=");
      const name = pair.slice(0, index);
      const value = pair.slice(index + 1);
      if (/max-age=0/i.test(raw) || value === "") jar.delete(name);
      else jar.set(name, value);
    }
    return response;
  }

  return {
    call,
    cookie,
    get: (suffix: string) => [...jar].find(([name]) => name.endsWith(suffix))?.[1],
  };
}
export type Browser = ReturnType<typeof browser>;

export async function signUp(client: Browser, email: string, password = PASSWORD) {
  const response = await client.call("/sign-up/email", {
    body: { email, password, name: "First Registrant" },
  });
  expect(response.status).toBe(200);
  return response;
}

let signInCallers = 0;

export async function signInStatus(t: Deployment, email: string, password = PASSWORD) {
  // A fresh address each time, so the sign-in limit per address never interferes.
  const client = browser(t, `198.51.100.${++signInCallers}`);
  const response = await client.call("/sign-in/email", { body: { email, password } });
  return response.status;
}

export async function bearerSession(t: Deployment, token: string) {
  const response = await browser(t).call("/get-session", {
    headers: { authorization: `Bearer ${token}` },
  });
  return (await response.json()) as { user: { id: string; email: string } } | null;
}

export async function googleRoundTrip(
  client: Browser,
  start: { path: "/sign-in/social" | "/link-social"; body: object },
) {
  const begin = await client.call(start.path, { body: { provider: "google", ...start.body } });
  expect(begin.status).toBe(200);
  const { url } = (await begin.json()) as { url: string };
  const state = new URL(url).searchParams.get("state");
  return client.call(`/callback/google?code=fake-code&state=${state}`, { origin: null });
}

type Model = "user" | "account" | "session" | "verification";
type Row = Record<string, unknown> & { _id: string };

/** Rows of a Better Auth table, which lives in the component. */
export async function authRows(t: Deployment, model: Model): Promise<Row[]> {
  const result = (await t.run((ctx) =>
    ctx.runQuery(components.betterAuth.adapter.findMany, {
      model,
      paginationOpts: { cursor: null, numItems: 500 },
    }),
  )) as { page: Row[] };
  return result.page;
}

export async function userByEmail(t: Deployment, email: string): Promise<Row> {
  const user = (await authRows(t, "user")).find((row) => row.email === email);
  if (!user) throw new Error(`no user ${email}`);
  return user;
}

export const accountsOf = async (t: Deployment, userId: string) =>
  (await authRows(t, "account")).filter((row) => row.userId === userId);

export const sessionsOf = async (t: Deployment, userId: string) =>
  (await authRows(t, "session")).filter((row) => row.userId === userId);

export async function setEmailVerified(t: Deployment, userId: string, emailVerified: boolean) {
  await t.run((ctx) =>
    ctx.runMutation(components.betterAuth.adapter.updateOne, {
      input: {
        model: "user",
        where: [{ field: "_id", value: userId }],
        update: { emailVerified },
      },
    }),
  );
}

export const events = () =>
  network.logs.flatMap((line) => {
    try {
      const parsed = JSON.parse(line) as { name?: string; userId?: string };
      return parsed.name ? [parsed] : [];
    } catch {
      return [];
    }
  });
