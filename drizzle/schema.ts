import { index, int, mysqlEnum, mysqlTable, text, timestamp, uniqueIndex, varchar } from "drizzle-orm/mysql-core";

/**
 * Core user table backing auth flow.
 * Extend this file with additional tables as your product grows.
 * Columns use camelCase to match both database fields and generated types.
 */
export const users = mysqlTable("users", {
  /**
   * Surrogate primary key. Auto-incremented numeric value managed by the database.
   * Use this for relations between tables.
   */
  id: int("id").autoincrement().primaryKey(),
  /** Manus OAuth identifier (openId) returned from the OAuth callback. Unique per user. */
  openId: varchar("openId", { length: 64 }).notNull().unique(),
  name: text("name"),
  email: varchar("email", { length: 320 }),
  loginMethod: varchar("loginMethod", { length: 64 }),
  role: mysqlEnum("role", ["user", "admin"]).default("user").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  lastSignedIn: timestamp("lastSignedIn").defaultNow().notNull(),
});

export type User = typeof users.$inferSelect;
export type InsertUser = typeof users.$inferInsert;

/**
 * Shared quota windows. Each row represents either one rolling minute bucket
 * or one provider-reset day bucket for exactly one configured model scope.
 * Rows are locked inside a transaction before an outbound provider call.
 */
export const quotaBuckets = mysqlTable(
  "quota_buckets",
  {
    id: int("id").autoincrement().primaryKey(),
    scope: varchar("scope", { length: 128 }).notNull(),
    windowType: mysqlEnum("windowType", ["minute", "day"]).notNull(),
    windowKey: varchar("windowKey", { length: 32 }).notNull(),
    requestCount: int("requestCount").notNull().default(0),
    tokenCount: int("tokenCount").notNull().default(0),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  table => [
    uniqueIndex("quota_buckets_scope_window_uq").on(table.scope, table.windowType, table.windowKey),
  ]
);

/**
 * Durable reservation handles let the service settle a conservative token
 * estimate downward only after a completed provider response, or release a
 * request only when it is known never to have reached the provider.
 */
export const quotaReservations = mysqlTable(
  "quota_reservations",
  {
    id: varchar("id", { length: 64 }).primaryKey(),
    scope: varchar("scope", { length: 128 }).notNull(),
    minuteWindowKey: varchar("minuteWindowKey", { length: 32 }).notNull(),
    dayWindowKey: varchar("dayWindowKey", { length: 32 }).notNull(),
    reservedTokens: int("reservedTokens").notNull(),
    actualTokens: int("actualTokens"),
    priority: mysqlEnum("priority", ["interactive", "background"]).notNull(),
    kind: mysqlEnum("kind", ["video", "token-count", "retry", "text"]).notNull(),
    status: mysqlEnum("status", ["reserved", "settled", "released", "charged"]).notNull().default("reserved"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    finalizedAt: timestamp("finalizedAt"),
  },
  table => [
    index("quota_reservations_scope_created_idx").on(table.scope, table.createdAt),
    index("quota_reservations_status_created_idx").on(table.status, table.createdAt),
  ]
);

/** A provider-level circuit breaker shared by every running server instance. */
export const providerCircuits = mysqlTable("provider_circuits", {
  scope: varchar("scope", { length: 128 }).primaryKey(),
  blockedUntil: timestamp("blockedUntil"),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});
