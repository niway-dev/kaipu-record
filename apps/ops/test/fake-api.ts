/** Stands in for the API's `/ops/v1/*` and `/api/admin-kit/*` routes (apps/cloud). */
import { afterEach, beforeEach, vi } from "vitest";

export const API_URL = "https://api.test";
export const API_SECRET = "test-ops-api-secret-0123456789abcdef";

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
    subscription: null,
    storage: { usedBytes: 0, capacityBytes: 250_000_000 },
  },
  {
    id: "kaipu-bea",
    email: "bea@example.com",
    name: "Bea",
    subscription: null,
    storage: { usedBytes: 0, capacityBytes: 250_000_000 },
  },
];

export const fakeState: {
  people: FakePerson[];
  events: FakeEvent[];
} = {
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
  if (pathname.endsWith("/people/list")) return { users: [], total: 0 };
  if (pathname.endsWith("/people/invitations")) return { invitations: [], total: 0 };
  if (pathname.endsWith("/people/sessions")) return { sessions: [] };
  if (pathname.includes("/people/")) return { ok: true };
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
  fakeState.people = initialPeople();
  fakeState.events = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(fakeFetch);
});

afterEach(() => vi.restoreAllMocks());
