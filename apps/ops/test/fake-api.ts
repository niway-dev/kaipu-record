/** Stands in for the API's `/ops/v1/*` routes (apps/cloud), which ops now reaches over HTTPS. */
import { afterEach, beforeEach, vi } from "vitest";

export const API_URL = "https://api.test";
export const API_SECRET = "test-ops-api-secret-0123456789abcdef";

const USERS = [
  { id: "kaipu-ana", email: "ana@example.com", name: "Ana" },
  { id: "kaipu-bea", email: "bea@example.com", name: "Bea" },
];

export type FakeInvite = { email: string; invitedAt: number };
export type FakePerson = {
  id: string;
  email: string;
  name: string;
  createdAt: number;
  blocked: boolean;
};

const initialPeople = (): FakePerson[] => [
  {
    id: "kaipu-ana",
    email: "ana@example.com",
    name: "Ana",
    createdAt: Date.UTC(2026, 0, 2),
    blocked: false,
  },
  {
    id: "kaipu-bea",
    email: "bea@example.com",
    name: "Bea",
    createdAt: Date.UTC(2026, 0, 3),
    blocked: false,
  },
];

export const fakeState: {
  mode: string;
  signUpUrl: string;
  invites: FakeInvite[];
  people: FakePerson[];
} = {
  mode: "allowlist",
  signUpUrl: "https://app.test/auth/signup",
  invites: [],
  people: initialPeople(),
};

type Asked = { route: string; body: Record<string, unknown>; init: RequestInit };

/** `answer` replaces the API's reply, to stand for an API that is down or wrong. */
export const api: { asked: Asked[]; answer?: () => Promise<Response> } = { asked: [] };

const normalize = (email: string) => email.trim().toLowerCase();

function reply(route: string, body: Record<string, unknown>): unknown {
  if (route === "users.findByEmail") {
    return { user: USERS.find((user) => user.email === body.email) ?? null };
  }
  if (route === "users.findByIds") {
    return { users: USERS.filter((user) => (body.ids as string[]).includes(user.id)) };
  }
  if (route === "users.search") {
    const query = String(body.query).trim().toLowerCase();
    return { users: USERS.filter((user) => user.email.includes(query)) };
  }
  if (route === "invites.list") {
    return { mode: fakeState.mode, signUpUrl: fakeState.signUpUrl, invites: fakeState.invites };
  }
  if (route === "invites.add") {
    const results = (body.emails as string[]).map((raw) => {
      const email = normalize(raw);
      if (fakeState.people.some((person) => normalize(person.email) === email)) {
        return { email, result: "has_account" };
      }
      if (fakeState.invites.some((invite) => invite.email === email)) {
        return { email, result: "already_invited" };
      }
      fakeState.invites.push({ email, invitedAt: Date.UTC(2026, 0, 10) });
      return { email, result: "invited" };
    });
    return { results };
  }
  if (route === "invites.cancel") {
    const email = normalize(String(body.email));
    const before = fakeState.invites.length;
    fakeState.invites = fakeState.invites.filter((invite) => invite.email !== email);
    return { cancelled: fakeState.invites.length !== before };
  }
  if (route === "people.list") {
    const query = typeof body.query === "string" ? body.query.trim().toLowerCase() : "";
    if (query) {
      return {
        people: fakeState.people
          .filter(
            (person) => person.email.includes(query) || person.name.toLowerCase().includes(query),
          )
          .slice(0, 10),
        nextCursor: null,
      };
    }
    const offset = typeof body.cursor === "string" ? Number(body.cursor) : 0;
    const page = fakeState.people.slice(offset, offset + 50);
    const next = offset + page.length;
    return { people: page, nextCursor: next < fakeState.people.length ? String(next) : null };
  }
  if (route === "people.block" || route === "people.unblock") {
    const person = fakeState.people.find((candidate) => candidate.id === body.id);
    if (!person) return { found: false };
    person.blocked = route === "people.block";
    return { found: true };
  }
  throw new Error(`unexpected fake API route: ${route}`);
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
  fakeState.mode = "allowlist";
  fakeState.signUpUrl = "https://app.test/auth/signup";
  fakeState.invites = [];
  fakeState.people = initialPeople();
  vi.spyOn(globalThis, "fetch").mockImplementation(fakeFetch);
});

afterEach(() => vi.restoreAllMocks());
