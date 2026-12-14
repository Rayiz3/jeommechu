import { and, eq, isNull, sql } from "drizzle-orm";
import { newId } from "../domain/ids";
import { errors as E } from "../messages/errors";
import type { DB } from "../store/db";
import {
  bans,
  dailySessions,
  events,
  feedback,
  type Member,
  members,
  memberVisits,
  type Team,
  teams,
  visits,
} from "../store/schema";

/**
 * Member lifecycle shared by tools and adapters (DESIGN.md 5.4, 7.2).
 * Slack identity: the channel is the team; whoever interacts first is registered.
 */

export function teamMembers(db: DB, teamId: string, opts: { includeInactive?: boolean } = {}) {
  const where = opts.includeInactive
    ? eq(members.teamId, teamId)
    : and(eq(members.teamId, teamId), isNull(members.deactivatedAt));
  return db.select().from(members).where(where).all();
}

export function memberById(db: DB, teamId: string, id: string): Member | null {
  return (
    db
      .select()
      .from(members)
      .where(and(eq(members.teamId, teamId), eq(members.id, id)))
      .get() ?? null
  );
}

export function memberBySlackId(db: DB, teamId: string, slackUserId: string): Member | null {
  return (
    db
      .select()
      .from(members)
      .where(and(eq(members.teamId, teamId), eq(members.slackUserId, slackUserId)))
      .get() ?? null
  );
}

/** Compares display names loosely: case, spaces and a leading @ are ignored. */
export function sameName(a: string, b: string): boolean {
  const norm = (s: string) =>
    s.normalize("NFC").replace(/^@/, "").replace(/\s+/g, "").toLowerCase();
  return norm(a) === norm(b);
}

/** `지수` → `지수 (2)` when the name is taken. */
export function uniqueMemberName(db: DB, teamId: string, base: string): string {
  const taken = new Set(teamMembers(db, teamId, { includeInactive: true }).map((m) => m.name));
  if (!taken.has(base)) return base;
  for (let i = 2; ; i++) if (!taken.has(`${base} (${i})`)) return `${base} (${i})`;
}

export function insertMember(
  db: DB,
  teamId: string,
  values: { name: string; role?: Member["role"]; slackUserId?: string | null },
): Member {
  return db
    .insert(members)
    .values({
      id: newId("m"),
      teamId,
      name: values.name,
      role: values.role ?? "member",
      slackUserId: values.slackUserId ?? null,
    })
    .returning()
    .get();
}

export function setMemberActive(db: DB, memberId: string, active: boolean, now = new Date()) {
  db.update(members)
    .set({ deactivatedAt: active ? null : now })
    .where(eq(members.id, memberId))
    .run();
}

export function activeAdminCount(db: DB, teamId: string): number {
  return teamMembers(db, teamId).filter((m) => m.role === "admin").length;
}

/** True when the member left a trace (feedback, visits, bans, confirmations, events). */
export function hasRecords(db: DB, memberId: string): boolean {
  const count = (table: any, col: any) =>
    db.select({ n: sql<number>`count(*)` }).from(table).where(eq(col, memberId)).get()!.n;
  return (
    count(feedback, feedback.memberId) +
      count(visits, visits.memberId) +
      count(bans, bans.memberId) +
      count(bans, bans.createdBy) +
      count(dailySessions, dailySessions.confirmedBy) +
      count(memberVisits, memberVisits.memberId) +
      count(memberVisits, memberVisits.reportedBy) +
      count(events, events.actorId) >
    0
  );
}

// ── Slack identity ────────────────────────────────────────────────────────────

export interface SlackProfile {
  slackUserId: string;
  /** Slack display name (falls back to real name in the adapter). */
  displayName: string;
}

export type SlackResolution =
  | { status: "member"; member: Member; created: boolean; reactivated: boolean }
  /** Unlinked members with the same name exist: ask the user before creating a new one. */
  | { status: "needs_link"; candidates: Member[] };

export function findTeamBySlackChannel(db: DB, channelId: string): Team | null {
  return db.select().from(teams).where(eq(teams.slackChannel, channelId)).get() ?? null;
}

/**
 * Connects a Slack channel to a team. The installer becomes admin (DESIGN.md 5.4).
 * The adapter resolves the installer with `resolveSlackMember` first.
 */
export function connectSlackChannel(db: DB, team: Team, channelId: string, installer: Member) {
  const other = findTeamBySlackChannel(db, channelId);
  if (other && other.id !== team.id) throw new Error(E.channelTaken(other.name));
  if (installer.teamId !== team.id) throw new Error(E.installerNotMember);
  db.transaction((tx) => {
    tx.update(teams).set({ slackChannel: channelId }).where(eq(teams.id, team.id)).run();
    tx.update(members).set({ role: "admin" }).where(eq(members.id, installer.id)).run();
  });
}

/**
 * Called by the Slack adapter on every interaction (button, mention, reply) before a tool runs.
 * Known user → that member (reactivated if they had left). Unknown user → registered automatically,
 * unless a member with the same name and no Slack account exists, in which case the adapter asks
 * whether they are the same person (`linkSlackMember` / `registerSlackMember`).
 */
export function resolveSlackMember(db: DB, team: Team, profile: SlackProfile): SlackResolution {
  const known = memberBySlackId(db, team.id, profile.slackUserId);
  if (known) {
    if (!known.deactivatedAt)
      return { status: "member", member: known, created: false, reactivated: false };
    setMemberActive(db, known.id, true);
    return {
      status: "member",
      member: { ...known, deactivatedAt: null },
      created: false,
      reactivated: true,
    };
  }
  const candidates = teamMembers(db, team.id, { includeInactive: true }).filter(
    (m) => m.slackUserId === null && sameName(m.name, profile.displayName),
  );
  if (candidates.length > 0) return { status: "needs_link", candidates };
  return {
    status: "member",
    member: registerSlackMember(db, team, profile),
    created: true,
    reactivated: false,
  };
}

/** Registers a new member for a Slack user ("아니요, 다른 사람이에요"). */
export function registerSlackMember(db: DB, team: Team, profile: SlackProfile): Member {
  const existing = memberBySlackId(db, team.id, profile.slackUserId);
  if (existing) return existing;
  const base = profile.displayName.trim() || profile.slackUserId;
  return insertMember(db, team.id, {
    name: uniqueMemberName(db, team.id, base),
    slackUserId: profile.slackUserId,
  });
}

/** Links a Slack user to an existing name-only member ("네, 같은 사람이에요"). */
export function linkSlackMember(db: DB, team: Team, memberId: string, slackUserId: string): Member {
  const target = memberById(db, team.id, memberId);
  if (!target) throw new Error(E.memberMissing);
  if (target.slackUserId && target.slackUserId !== slackUserId)
    throw new Error(E.memberLinkedElsewhere(target.name));
  const owner = memberBySlackId(db, team.id, slackUserId);
  if (owner && owner.id !== target.id) throw new Error(E.slackAccountTaken(owner.name));
  return db
    .update(members)
    .set({ slackUserId, deactivatedAt: null })
    .where(eq(members.id, target.id))
    .returning()
    .get();
}

/** Slack `member_left_channel`: keep history, drop from lunch. */
export function deactivateSlackMember(db: DB, team: Team, slackUserId: string, now = new Date()) {
  const m = memberBySlackId(db, team.id, slackUserId);
  if (m && !m.deactivatedAt) setMemberActive(db, m.id, false, now);
  return m;
}
