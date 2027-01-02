/** Stands in for the API's `/ops/v1/*` and `/api/admin-kit/*` routes (apps/cloud). */
import { afterEach, beforeEach, vi } from "vitest";

export const API_URL = "https://api.test";
export const API_SECRET = "test-ops-api-secret-0123456789abcdef";

const USERS = [
  { id: "kaipu-ana", email: "ana@example.com", name: "Ana" },
  { id: "kaipu-bea", email: "bea@example.com", name: "Bea" },
];

export type FakeInvite = { email: string; invitedAt: number };
export type FakeSubscription = {
  plan: string;
  status: "active" | "canceled" | "past_due";
  provider: string;
  currentPeriodEnd: number | null;
  inForce: boolean;
  updatedAt: number;
};
export type FakePerson = {
  id: string;
  email: string;
  name: string;
  createdAt: number;
  blocked: boolean;
  subscription: FakeSubscription | null;
  storage: { usedBytes: number; capacityBytes: number | null };
};
export type FakeEvent = {
  id: string;
  userId: string;
  kind: "granted" | "renewed" | "revoked";
  source: string;
  plan: string;
  months: number | null;
  periodStart: number | null;
  periodEnd: number | null;
  note: string | null;
  createdAt: number;
};

const initialPeople = (): FakePerson[] => [
  {
    id: "kaipu-ana",
    email: "ana@example.com",
    name: "Ana",
    createdAt: Date.UTC(2026, 0, 2),
    blocked: false,
    subscription: null,
    storage: { usedBytes: 0, capacityBytes: 250_000_000 },
  },
  {
    id: "kaipu-bea",
    email: "bea@example.com",
    name: "Bea",
    createdAt: Date.UTC(2026, 0, 3),
    blocked: false,
    subscription: null,
    storage: { usedBytes: 0, capacityBytes: 250_000_000 },
  },
];

export const fakeState: {
  mode: string;
  signUpUrl: string;
  invites: FakeInvite[];
  people: FakePerson[];
  events: FakeEvent[];
} = {
  mode: "allowlist",
  signUpUrl: "https://app.test/auth/signup",
  invites: [],
  people: initialPeople(),
  events: [],
};

type Asked = { route: string; body: Record<string, unknown>; init: RequestInit };
export type AskedAdminKit = {
  method: string;
  path: string;
  query: string;
  body: string;
  headers: Headers;
  init: RequestInit;
};

/** `answer` replaces the API's reply, to stand for an API that is down or wrong. */
export const api: { asked: Asked[]; answer?: () => Promise<Response> } = { asked: [] };

/** `answer` replaces the Admin Kit reply; `asked` records what reached the upstream. */
export const adminKit: {
  asked: AskedAdminKit[];
  answer?: (url: URL, init: RequestInit) => Promise<Response>;
} = { asked: [] };

const normalize = (email: string) => email.trim().toLowerCase();

function addUtcMonths(timestamp: number, months: number): number {
  const date = new Date(timestamp);
  const day = date.getUTCDate();
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() + months);
  const lastDay = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
  date.setUTCDate(Math.min(day, lastDay));
  return date.getTime();
}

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
  if (route === "people.grantPlan") {
    const person = fakeState.people.find((candidate) => candidate.id === body.id);
    if (!person) return { result: "not_found" };
    const current = person.subscription;
    if (current && current.provider !== "manual") {
      return { result: "provider_owned", provider: current.provider };
    }
    const expected = body.expectedUpdatedAt as number | null;
    if ((current?.updatedAt ?? null) !== expected) return { result: "changed" };
    const months = body.months as number | null;
    const now = Date.now();
    const note = typeof body.note === "string" ? body.note : null;
    if (current && current.plan === "pro" && current.inForce) {
      if (current.currentPeriodEnd === null) return { result: "open_ended" };
      const start = current.currentPeriodEnd;
      const end = months === null ? null : addUtcMonths(start, months);
      const updatedAt = Math.max(now, current.updatedAt + 1);
      person.subscription = {
        ...current,
        currentPeriodEnd: end,
        inForce: true,
        updatedAt,
      };
      fakeState.events.push({
        id: `event-${fakeState.events.length + 1}`,
        userId: person.id,
        kind: "renewed",
        source: "ops",
        plan: "pro",
        months,
        periodStart: start,
        periodEnd: end,
        note,
        createdAt: now,
      });
      return { result: "renewed" };
    }
    const start = now;
    const end = months === null ? null : addUtcMonths(start, months);
    const updatedAt = Math.max(now, (current?.updatedAt ?? 0) + 1);
    person.subscription = {
      plan: "pro",
      status: "active",
      provider: "manual",
      currentPeriodEnd: end,
      inForce: true,
      updatedAt,
    };
    fakeState.events.push({
      id: `event-${fakeState.events.length + 1}`,
      userId: person.id,
      kind: "granted",
      source: "ops",
      plan: "pro",
      months,
      periodStart: start,
      periodEnd: end,
      note,
      createdAt: now,
    });
    return { result: "granted" };
  }
  if (route === "people.revokePlan") {
    const person = fakeState.people.find((candidate) => candidate.id === body.id);
    if (!person) return { result: "not_found" };
    const current = person.subscription;
    if (!current) return { result: "changed" };
    if (current.provider !== "manual") {
      return { result: "provider_owned", provider: current.provider };
    }
    if (current.updatedAt !== body.expectedUpdatedAt) return { result: "changed" };
    const now = Date.now();
    person.subscription = null;
    fakeState.events.push({
      id: `event-${fakeState.events.length + 1}`,
      userId: person.id,
      kind: "revoked",
      source: "ops",
      plan: current.plan,
      months: null,
      periodStart: null,
      periodEnd: now,
      note: null,
      createdAt: now,
    });
    return { result: "revoked" };
  }
  if (route === "people.planHistory") {
    const person = fakeState.people.find((candidate) => candidate.id === body.id);
    if (!person) return { person: null, events: [] };
    const events = fakeState.events
      .filter((event) => event.userId === person.id)
      .reverse()
      .map(({ userId: _userId, ...event }) => event);
    return { person, events };
  }
  throw new Error(`unexpected fake API route: ${route}`);
}

function adminKitReply(pathname: string): unknown {
  if (pathname.endsWith("/features/config")) {
    return {
      models: {},
      features: [
        { key: "synced-workspaces", default: false, labs: false },
        { key: "workspace-directory", default: false, labs: false },
        { key: "cloud-uploads", default: false, labs: false },
        { key: "library-sweep", default: false, labs: false },
      ],
      modes: ["on", "off", "targeted"],
      peopleSearch: true,
    };
  }
  if (pathname.endsWith("/features/list")) {
    return {
      features: [
        { key: "synced-workspaces", mode: "targeted", default: false, optInAllowed: false },
        { key: "workspace-directory", mode: "targeted", default: false, optInAllowed: false },
        { key: "cloud-uploads", mode: "targeted", default: false, optInAllowed: false },
        { key: "library-sweep", mode: "targeted", default: false, optInAllowed: false },
      ],
    };
  }
  if (pathname.endsWith("/features/stats")) return { total: 4, grants: 0, optIns: 0 };
  if (pathname.endsWith("/features/grants")) return { grants: [] };
  if (pathname.endsWith("/features/people")) return { people: [] };
  if (pathname.endsWith("/features/set-state")) return { ok: true };
  if (pathname.endsWith("/features/grant")) return { ok: true };
  if (pathname.endsWith("/features/revoke")) return { ok: true };
  return { error: "not_found" };
}

async function fakeFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const url = new URL(String(input));
  if (url.origin !== API_URL) throw new Error(`unexpected fetch: ${url.origin}`);

  if (url.pathname.startsWith("/api/admin-kit/")) {
    const headers = new Headers(init.headers);
    adminKit.asked.push({
      method: init.method ?? "GET",
      path: url.pathname,
      query: url.search,
      body:
        init.body instanceof ArrayBuffer
          ? new TextDecoder().decode(init.body)
          : String(init.body ?? ""),
      headers,
      init,
    });
    if (adminKit.answer) return adminKit.answer(url, init);
    if (headers.get("authorization") !== `Bearer ${API_SECRET}`) {
      return Response.json({ code: "UNAUTHORIZED", message: "Unauthorized" }, { status: 401 });
    }
    return Response.json(adminKitReply(url.pathname));
  }

  if (!url.pathname.startsWith("/ops/v1/")) throw new Error(`unexpected fetch: ${url.pathname}`);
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
  adminKit.asked = [];
  delete adminKit.answer;
  fakeState.mode = "allowlist";
  fakeState.signUpUrl = "https://app.test/auth/signup";
  fakeState.invites = [];
  fakeState.people = initialPeople();
  fakeState.events = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(fakeFetch);
});

afterEach(() => vi.restoreAllMocks());
