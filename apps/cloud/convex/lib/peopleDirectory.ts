/**
 * Kaipu's accounts as the Admin Kit People add-on reads them: the Better Auth users, whether
 * `accessRules` blocks them, and their sessions. Nothing here answers a token or an IP address.
 */
import { KitError, type DirectoryUser, type UserDirectoryPort } from "niway-admin-kit";

import { components, internal } from "../_generated/api";
import type { AdminKitCtx } from "../identity";
import { personFacts } from "./personFacts";
import { normalizeEmail } from "./signupGate";
import { findRawByIds, MAX_IDS, type UserDoc } from "./userDirectory";

/** Each page is one query, so this is what one transaction reads. */
export const SCAN_PAGE_SIZE = 500;
/**
 * How long one request keeps reading accounts. `apps/ops` stops waiting at 5 s
 * (admin-kit-proxy.ts), and the request has more to do than this.
 */
export const SCAN_DEADLINE_MS = 3_000;
const SESSION_PAGE_SIZE = 200;
/** What an account export carries of each. */
const EXPORT_ROWS = 100;

type AccountDoc = UserDoc & { emailVerified?: boolean };
type SessionDoc = {
  _id: string;
  createdAt: number;
  expiresAt: number;
  userAgent?: string | null;
};
type Page<Doc> = { page: Doc[]; isDone: boolean; continueCursor: string };
/** Blocked addresses, with the reason the operator wrote. */
type Blocked = ReadonlyMap<string, string | null>;
type BlockRow = { email: string; reason: string | null };
/** Accounts in email order. `after` is the last address read, matched or not. */
type Batch = { users: AccountDoc[]; blocked: Blocked; after: string | null; isDone: boolean };

const toBlocked = (rows: BlockRow[]): Blocked =>
  new Map(rows.map(({ email, reason }) => [email, reason]));

function toDirectoryUser(user: AccountDoc, blocked: Blocked): DirectoryUser {
  const email = normalizeEmail(user.email);
  return {
    id: user._id,
    email: user.email,
    name: user.name,
    status: blocked.has(email) ? "blocked" : "active",
    createdAt: new Date(user.createdAt),
    emailVerified: user.emailVerified === true,
    banReason: blocked.get(email) ?? null,
  };
}

async function blockedAmong(ctx: AdminKitCtx, users: AccountDoc[]): Promise<Blocked> {
  if (users.length === 0) return new Map();
  const emails = users.map((user) => normalizeEmail(user.email)).sort();
  const rows: BlockRow[] = await ctx.runQuery(internal.accessRules.blockedBetween, {
    from: emails[0]!,
    to: emails.at(-1)!,
  });
  return toBlocked(rows);
}

/** The next accounts in email order. An address is unique, so the last one read is the cursor. */
async function readAccounts(
  ctx: AdminKitCtx,
  after: string | null,
  numItems: number,
): Promise<Batch> {
  const { page, isDone } = (await ctx.runQuery(components.betterAuth.adapter.findMany, {
    model: "user",
    ...(after === null
      ? {}
      : { where: [{ field: "email" as const, operator: "gt" as const, value: after }] }),
    sortBy: { field: "email", direction: "asc" },
    paginationOpts: { cursor: null, numItems },
  })) as Page<AccountDoc>;
  return {
    users: page,
    blocked: await blockedAmong(ctx, page),
    after: page.at(-1)?.email ?? after,
    isDone: isDone || page.length === 0,
  };
}

/** The next blocked accounts. A block can outlive its account; those have nobody to show. */
async function readBlockedAccounts(ctx: AdminKitCtx, after: string | null): Promise<Batch> {
  const rows: BlockRow[] = await ctx.runQuery(internal.accessRules.blockedAfter, {
    after: after ?? "",
    limit: MAX_IDS,
  });
  const users = await Promise.all(
    rows.map(
      ({ email }) =>
        ctx.runQuery(components.betterAuth.adapter.findOne, {
          model: "user",
          where: [{ field: "email", value: email }],
        }) as Promise<AccountDoc | null>,
    ),
  );
  return {
    users: users.filter((user) => user !== null),
    blocked: toBlocked(rows),
    after: rows.at(-1)?.email ?? after,
    isDone: rows.length < MAX_IDS,
  };
}

const BROWSERS: [RegExp, string][] = [
  [/\bElectron\//, "Kaipu desktop"],
  // In order: an Edge or Opera user agent also names Chrome, and Chrome names Safari.
  [/\b(Edg|EdgA|EdgiOS)\//, "Edge"],
  [/\b(OPR|OPT)\//, "Opera"],
  [/\b(Firefox|FxiOS)\//, "Firefox"],
  [/\b(Chrome|CriOS)\//, "Chrome"],
  [/\bSafari\//, "Safari"],
];
const SYSTEMS: [RegExp, string][] = [
  // In order: iOS says "like Mac OS X", and Android says "Linux".
  [/\b(iPhone|iPad|iPod)\b/, "iOS"],
  [/\bAndroid\b/, "Android"],
  [/\bCrOS\b/, "ChromeOS"],
  [/\bWindows\b/, "Windows"],
  [/\bMacintosh\b/, "macOS"],
  [/\bLinux\b/, "Linux"],
];

/** E.g. `Chrome · macOS`. The raw user agent never leaves the server. */
export function deviceLabel(userAgent: string | null | undefined): string | null {
  const read = (userAgent ?? "").slice(0, 1024);
  const first = (names: [RegExp, string][]) => names.find(([pattern]) => pattern.test(read))?.[1];
  return [first(BROWSERS), first(SYSTEMS)].filter(Boolean).join(" · ") || null;
}

async function listUserSessions(ctx: AdminKitCtx, userId: string, { limit }: { limit: number }) {
  const now = Date.now();
  const live: SessionDoc[] = [];
  let cursor: string | null = null;
  let isDone = false;
  while (!isDone && live.length <= limit) {
    const result = (await ctx.runQuery(components.betterAuth.adapter.findMany, {
      model: "session",
      where: [{ field: "userId", value: userId }],
      sortBy: { field: "createdAt", direction: "desc" },
      paginationOpts: { cursor, numItems: SESSION_PAGE_SIZE },
    })) as Page<SessionDoc>;
    live.push(...result.page.filter((session) => session.expiresAt > now));
    ({ isDone, continueCursor: cursor } = result);
  }
  return {
    sessions: live.slice(0, limit).map((session) => ({
      id: session._id,
      device: deviceLabel(session.userAgent),
      createdAt: new Date(session.createdAt),
      expiresAt: new Date(session.expiresAt),
    })),
    truncated: live.length > limit,
  };
}

export const peopleDirectory: UserDirectoryPort<AdminKitCtx> = {
  /**
   * A search reads the accounts in email order until the page is full, because a Convex search
   * index matches words and prefixes, not the middle of an address. At the deadline it answers
   * what it found with a cursor, so the panel's Next continues from there.
   */
  async listUsers(ctx, { search, status, limit, cursor }) {
    if (status === "inactive") return { users: [], nextCursor: null };
    const needle = search?.trim().toLowerCase() ?? "";
    // One more than asked: it says whether there is a next page.
    const pageSize = needle || status === "active" ? SCAN_PAGE_SIZE : limit + 1;
    const deadline = Date.now() + SCAN_DEADLINE_MS;
    const found: DirectoryUser[] = [];
    let after = cursor ?? null;
    for (;;) {
      const batch =
        status === "blocked"
          ? await readBlockedAccounts(ctx, after)
          : await readAccounts(ctx, after, pageSize);
      for (const account of batch.users) {
        const user = toDirectoryUser(account, batch.blocked);
        const matches =
          user.email.toLowerCase().includes(needle) || user.name?.toLowerCase().includes(needle);
        if (!matches || (status === "active" && user.status !== "active")) continue;
        if (found.length === limit) return { users: found, nextCursor: found.at(-1)!.email };
        found.push(user);
      }
      after = batch.after;
      if (batch.isDone) return { users: found, nextCursor: null };
      if (Date.now() >= deadline) return { users: found, nextCursor: after };
    }
  },

  async findUsersByIds(ctx, ids) {
    const unique = [...new Set(ids)];
    const users: AccountDoc[] = [];
    for (let from = 0; from < unique.length; from += MAX_IDS) {
      users.push(...(await findRawByIds(ctx, unique.slice(from, from + MAX_IDS))));
    }
    const blocked = await blockedAmong(ctx, users);
    return users.map((user) => toDirectoryUser(user, blocked));
  },

  /** No totals when the accounts take too long to count: a partial number would read as the whole. */
  async countByStatus(ctx) {
    const deadline = Date.now() + SCAN_DEADLINE_MS;
    let total = 0;
    let blocked = 0;
    let after: string | null = null;
    for (;;) {
      const batch: Batch = await readAccounts(ctx, after, SCAN_PAGE_SIZE);
      total += batch.users.length;
      blocked += batch.users.filter((user) => batch.blocked.has(normalizeEmail(user.email))).length;
      if (batch.isDone) return { total, active: total - blocked, blocked };
      if (Date.now() >= deadline) return {};
      after = batch.after;
    }
  },

  async setUserStatus(ctx, { userId, status, reason }) {
    if (status === "inactive") {
      throw new KitError(
        "BAD_REQUEST",
        "STATUS_UNAVAILABLE",
        "Kaipu accounts are active or blocked",
      );
    }
    const { found }: { found: boolean } =
      status === "blocked"
        ? await ctx.runMutation(internal.accessRules.block, {
            userId,
            ...(reason ? { reason } : {}),
          })
        : await ctx.runMutation(internal.accessRules.unblock, { userId });
    if (!found) throw new KitError("NOT_FOUND", "USER_NOT_FOUND", "That account no longer exists");
  },

  listUserSessions,

  async revokeUserSession(ctx, { userId, sessionId }) {
    const ended = (await ctx.runMutation(components.betterAuth.adapter.deleteOne, {
      input: {
        model: "session",
        where: [
          { field: "_id", value: sessionId },
          { field: "userId", value: userId },
        ],
      },
    })) as SessionDoc | null | undefined;
    return Boolean(ended && ended.expiresAt > Date.now());
  },

  async revokeAllUserSessions(ctx, userId) {
    await ctx.runMutation(internal.accessRules.endSessions, { userId });
  },

  async deleteUser(ctx, { userId }) {
    await ctx.runMutation(internal.accountDeletion.deleteNow, { userId });
  },

  /** Kaipu's own part of an account export. Recordings stay out: the person can download them. */
  async exportUserData(ctx, userId) {
    const [[facts], methods, sessions] = await Promise.all([
      personFacts(ctx, [userId]),
      ctx.runQuery(components.betterAuth.adapter.findMany, {
        model: "account",
        where: [{ field: "userId", value: userId }],
        paginationOpts: { cursor: null, numItems: EXPORT_ROWS },
      }) as Promise<Page<{ providerId: string; createdAt: number }>>,
      listUserSessions(ctx, userId, { limit: EXPORT_ROWS }),
    ]);
    return {
      records: {
        plan: facts!.subscription,
        storage: facts!.storage,
        signInMethods: methods.page.map(({ providerId, createdAt }) => ({
          method: providerId,
          createdAt: new Date(createdAt),
        })),
        sessions: sessions.sessions,
      },
      truncated: sessions.truncated || !methods.isDone,
    };
  },
};
