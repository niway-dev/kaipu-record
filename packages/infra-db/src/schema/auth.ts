import { relations } from "drizzle-orm";
import { text, timestamp, boolean, index, uniqueIndex, integer, bigint } from "drizzle-orm/pg-core";
import { createTable } from "../utils/table-creator";
import { recordingTable } from "./recording";
import { subscriptionTable } from "./subscription";

export const userTable = createTable("user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: boolean("email_verified").default(false).notNull(),
  image: text("image"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at")
    .defaultNow()
    .$onUpdate(() => /* @__PURE__ */ new Date())
    .notNull(),
});

export const sessionTable = createTable(
  "session",
  {
    id: text("id").primaryKey(),
    expiresAt: timestamp("expires_at").notNull(),
    token: text("token").notNull().unique(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .$onUpdate(() => /* @__PURE__ */ new Date())
      .notNull(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    userId: text("user_id")
      .notNull()
      .references(() => userTable.id, { onDelete: "cascade" }),
  },
  (table) => [index("session_userId_idx").on(table.userId)],
);

export const accountTable = createTable(
  "account",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => userTable.id, { onDelete: "cascade" }),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: timestamp("access_token_expires_at"),
    refreshTokenExpiresAt: timestamp("refresh_token_expires_at"),
    scope: text("scope"),
    password: text("password"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .$onUpdate(() => /* @__PURE__ */ new Date())
      .notNull(),
  },
  (table) => [
    index("account_userId_idx").on(table.userId),
    // One Kaipu user per external identity (NIW2-219, Q10). Better Auth checks this in code
    // (findAccount) but two parallel OAuth callbacks could both pass that check.
    uniqueIndex("account_provider_account_uidx").on(table.providerId, table.accountId),
  ],
);

export const verificationTable = createTable(
  "verification",
  {
    id: text("id").primaryKey(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: timestamp("expires_at").notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .defaultNow()
      .$onUpdate(() => /* @__PURE__ */ new Date())
      .notNull(),
  },
  (table) => [index("verification_identifier_idx").on(table.identifier)],
);

export const userRelations = relations(userTable, ({ many, one }) => ({
  sessions: many(sessionTable),
  accounts: many(accountTable),
  recordings: many(recordingTable),
  subscription: one(subscriptionTable),
}));

export const sessionRelations = relations(sessionTable, ({ one }) => ({
  user: one(userTable, {
    fields: [sessionTable.userId],
    references: [userTable.id],
  }),
}));

export const accountRelations = relations(accountTable, ({ one }) => ({
  user: one(userTable, {
    fields: [accountTable.userId],
    references: [userTable.id],
  }),
}));

/**
 * Better Auth rate-limit counters (`rateLimit.storage: "database"`).
 *
 * Workers keep no state between isolates, so in-memory counters would let an
 * attacker spread attempts across isolates. Better Auth's database storage
 * updates this table with conditional increments, which keeps the limit exact
 * under concurrent requests. The table must exist before the API that uses it
 * is deployed (`bun run db:push`): a missing table fails every auth request.
 */
export const rateLimitTable = createTable("rate_limit", {
  id: text("id").primaryKey(),
  key: text("key").notNull().unique(),
  count: integer("count").notNull(),
  lastRequest: bigint("last_request", { mode: "number" }).notNull(),
});

/**
 * Per-key feature flag state for the `features` add-on (`niway-admin-kit/features`).
 * No row means the key is `targeted` with opt-in disallowed, so the registry default wins.
 */
export const featureStateTable = createTable("feature_state", {
  id: text("id").primaryKey(),
  key: text("key").notNull().unique(),
  mode: text("mode").notNull().default("targeted"),
  optInAllowed: boolean("opt_in_allowed").notNull().default(false),
  updatedBy: text("updated_by"),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

/**
 * Per-person feature grants and Labs opt-ins for the `features` add-on. One row per
 * (user, key); deleting the user removes their grants and opt-ins.
 */
export const featureGrantTable = createTable(
  "feature_grant",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => userTable.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    source: text("source").notNull(),
    decidedBy: text("decided_by"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (table) => [uniqueIndex("feature_grant_userId_key_uidx").on(table.userId, table.key)],
);
