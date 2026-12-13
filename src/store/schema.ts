import { index, integer, real, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import type { AspectFeedback } from "../domain/aspects";

const createdAt = () =>
  integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date());

export const teams = sqliteTable(
  "teams",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull().unique(),
    slackChannel: text("slack_channel"),
    lat: real("lat"),
    lng: real("lng"),
    address: text("address"),
    timezone: text("timezone").notNull().default("Asia/Seoul"),
    /** Raw stored settings; resolved with defaults by `resolveTeamSettings`. */
    settings: text("settings", { mode: "json" })
      .$type<Record<string, unknown>>()
      .notNull()
      .$defaultFn(() => ({})),
    exploreCredit: real("explore_credit").notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("teams_slack_channel").on(t.slackChannel)],
);

export const members = sqliteTable(
  "members",
  {
    id: text("id").primaryKey(),
    teamId: text("team_id")
      .notNull()
      .references(() => teams.id),
    name: text("name").notNull(),
    slackUserId: text("slack_user_id"),
    role: text("role", { enum: ["admin", "member"] })
      .notNull()
      .default("member"),
    settings: text("settings", { mode: "json" })
      .$type<Record<string, unknown>>()
      .notNull()
      .$defaultFn(() => ({})),
    /** Set when the member left (e.g. the Slack channel). Kept for history, excluded from lunch. */
    deactivatedAt: integer("deactivated_at", { mode: "timestamp_ms" }),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("members_team_name").on(t.teamId, t.name),
    uniqueIndex("members_team_slack").on(t.teamId, t.slackUserId),
  ],
);

export const places = sqliteTable(
  "places",
  {
    id: text("id").primaryKey(),
    teamId: text("team_id")
      .notNull()
      .references(() => teams.id),
    name: text("name").notNull(),
    genre: text("genre").notNull(),
    category: text("category"),
    lat: real("lat"),
    lng: real("lng"),
    address: text("address"),
    /** Manually entered distance in meters, used when coordinates are unknown. */
    distanceM: integer("distance_m"),
    priceMin: integer("price_min"),
    priceMax: integer("price_max"),
    hours: text("hours"),
    note: text("note"),
    source: text("source", { enum: ["manual", "kakao"] })
      .notNull()
      .default("manual"),
    sourceId: text("source_id"),
    sourceUrl: text("source_url"),
    removedAt: integer("removed_at", { mode: "timestamp_ms" }),
    removedReason: text("removed_reason"),
    createdAt: createdAt(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }),
  },
  (t) => [
    index("places_team").on(t.teamId),
    index("places_source").on(t.teamId, t.source, t.sourceId),
  ],
);

export interface SessionCandidate {
  placeId: string;
  slot: "regular" | "explore";
  probability: number;
}

export interface SlackCardLine {
  placeId: string;
  text: string;
}

export const dailySessions = sqliteTable(
  "daily_sessions",
  {
    id: text("id").primaryKey(),
    teamId: text("team_id")
      .notNull()
      .references(() => teams.id),
    date: text("date").notNull(),
    candidates: text("candidates", { mode: "json" }).$type<SessionCandidate[]>().notNull(),
    /** Every place shown today, including those replaced by rerolls. */
    shownPlaceIds: text("shown_place_ids", { mode: "json" }).$type<string[]>().notNull(),
    seed: integer("seed").notNull(),
    exploreUsed: integer("explore_used").notNull().default(0),
    confirmedPlaceId: text("confirmed_place_id").references(() => places.id),
    confirmedBy: text("confirmed_by").references(() => members.id),
    skippedMemberIds: text("skipped_member_ids", { mode: "json" })
      .$type<string[]>()
      .notNull()
      .$defaultFn(() => []),
    slackTs: text("slack_ts"),
    /** Candidate lines (with reasons) as shown on the Slack card, so the card can be redrawn. */
    slackCard: text("slack_card", { mode: "json" }).$type<SlackCardLine[]>(),
    feedbackSentAt: integer("feedback_sent_at", { mode: "timestamp_ms" }),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("daily_sessions_team_date").on(t.teamId, t.date)],
);

/** One team visit per team per day (DESIGN.md 5.3). */
export const visits = sqliteTable(
  "visits",
  {
    id: text("id").primaryKey(),
    teamId: text("team_id")
      .notNull()
      .references(() => teams.id),
    placeId: text("place_id")
      .notNull()
      .references(() => places.id),
    date: text("date").notNull(),
    basis: text("basis", { enum: ["confirm", "feedback", "report"] }).notNull(),
    memberId: text("member_id").references(() => members.id),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("visits_team_date").on(t.teamId, t.date)],
);

export const feedback = sqliteTable(
  "feedback",
  {
    id: text("id").primaryKey(),
    teamId: text("team_id")
      .notNull()
      .references(() => teams.id),
    memberId: text("member_id")
      .notNull()
      .references(() => members.id),
    placeId: text("place_id")
      .notNull()
      .references(() => places.id),
    date: text("date").notNull(),
    rating: integer("rating"),
    aspects: text("aspects", { mode: "json" })
      .$type<AspectFeedback[]>()
      .notNull()
      .$defaultFn(() => []),
    note: text("note"),
    source: text("source").notNull(),
    createdAt: createdAt(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }),
  },
  (t) => [uniqueIndex("feedback_member_place_date").on(t.memberId, t.placeId, t.date)],
);

export const bans = sqliteTable(
  "bans",
  {
    id: text("id").primaryKey(),
    teamId: text("team_id")
      .notNull()
      .references(() => teams.id),
    placeId: text("place_id")
      .notNull()
      .references(() => places.id),
    /** null = team-wide ban. */
    memberId: text("member_id").references(() => members.id),
    /** Exclusive end date. */
    until: text("until").notNull(),
    reason: text("reason"),
    createdBy: text("created_by").references(() => members.id),
    createdAt: createdAt(),
  },
  (t) => [index("bans_team").on(t.teamId)],
);

export const events = sqliteTable(
  "events",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    teamId: text("team_id").notNull(),
    actorId: text("actor_id").notNull(),
    tool: text("tool").notNull(),
    input: text("input", { mode: "json" }).notNull(),
    result: text("result", { mode: "json" }),
    undo: text("undo", { mode: "json" }),
    source: text("source").notNull(),
    rawText: text("raw_text"),
    createdAt: createdAt(),
    undoneAt: integer("undone_at", { mode: "timestamp_ms" }),
  },
  (t) => [index("events_team_actor").on(t.teamId, t.actorId)],
);

export const confirmTokens = sqliteTable("confirm_tokens", {
  token: text("token").primaryKey(),
  teamId: text("team_id").notNull(),
  actorId: text("actor_id").notNull(),
  tool: text("tool").notNull(),
  input: text("input", { mode: "json" }).notNull(),
  summary: text("summary").notNull(),
  expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
});

/** Personal API tokens for MCP (DESIGN.md 8.3). Only the SHA-256 hash is stored. */
export const apiTokens = sqliteTable(
  "api_tokens",
  {
    id: text("id").primaryKey(),
    teamId: text("team_id")
      .notNull()
      .references(() => teams.id),
    memberId: text("member_id")
      .notNull()
      .references(() => members.id),
    label: text("label"),
    hash: text("hash").notNull().unique(),
    /** First characters of the token, to tell tokens apart in lists. */
    prefix: text("prefix").notNull(),
    createdAt: createdAt(),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }),
    lastUsedAt: integer("last_used_at", { mode: "timestamp_ms" }),
    revokedAt: integer("revoked_at", { mode: "timestamp_ms" }),
  },
  (t) => [index("api_tokens_member").on(t.memberId)],
);

export type Team = typeof teams.$inferSelect;
export type ApiToken = typeof apiTokens.$inferSelect;
export type Member = typeof members.$inferSelect;
export type Place = typeof places.$inferSelect;
export type DailySession = typeof dailySessions.$inferSelect;
export type Visit = typeof visits.$inferSelect;
export type Feedback = typeof feedback.$inferSelect;
export type Ban = typeof bans.$inferSelect;
export type EventRow = typeof events.$inferSelect;
