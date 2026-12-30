/** Stands in for the API's `/ops/v1/*` routes (apps/cloud), which ops now reaches over HTTPS. */
import { afterEach, beforeEach, vi } from "vitest";

export const API_URL = "https://api.test";
export const API_SECRET = "test-ops-api-secret-0123456789abcdef";

const USERS = [
  { id: "kaipu-ana", email: "ana@example.com", name: "Ana" },
  { id: "kaipu-bea", email: "bea@example.com", name: "Bea" },
];

type Asked = { route: string; body: Record<string, unknown>; init: RequestInit };

/** `answer` replaces the API's reply, to stand for an API that is down or wrong. */
export const api: { asked: Asked[]; answer?: () => Promise<Response> } = { asked: [] };

function reply(route: string, body: { email?: string; ids?: string[]; query?: string }) {
  if (route === "users.findByEmail") {
    return { user: USERS.find((user) => user.email === body.email) ?? null };
  }
  if (route === "users.findByIds") {
    return { users: USERS.filter((user) => body.ids!.includes(user.id)) };
  }
  const query = body.query!.trim().toLowerCase();
  return { users: USERS.filter((user) => user.email.includes(query)) };
}

async function fakeFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const url = new URL(String(input));
  if (url.origin !== API_URL || !url.pathname.startsWith("/ops/v1/")) {
    throw new Error(`unexpected fetch: ${url.origin}`);
  }
  const route = url.pathname.slice("/ops/v1/".length);
  const body = JSON.parse(String(init.body));
  api.asked.push({ route, body, init });
  if (api.answer) return api.answer();
  if (new Headers(init.headers).get("authorization") !== `Bearer ${API_SECRET}`) {
    return Response.json({}, { status: 401 });
  }
  return Response.json(reply(route, body));
}

beforeEach(() => {
  api.asked = [];
  delete api.answer;
  vi.spyOn(globalThis, "fetch").mockImplementation(fakeFetch);
});

afterEach(() => vi.restoreAllMocks());
