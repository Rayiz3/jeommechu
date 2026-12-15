import { and, eq, gte } from "drizzle-orm";
import { addDays, type DateStr } from "../core";
import { aspectLabel } from "../domain/aspects";
import { localClock } from "../domain/clock";
import { feedbackTimeOf, resolveTeamSettings } from "../domain/settings";
import type { DB } from "../store/db";
import {
  dailySessions,
  feedback,
  feedbackDeclines,
  type Member,
  type Team,
  visits,
} from "../store/schema";

/**
 * Per-member feedback asks (DESIGN.md 8.2). An ask is computed, not stored: a lunch day in the last
 * few days that the member has neither rated (from any channel) nor declined nor skipped. So an
 * answer in Slack closes the ask in Claude and vice versa.
 */

/** How far back members are still asked about. */
export const PENDING_DAYS = 3;

export interface PendingAsk {
  date: DateStr;
  /** Where the team went, if known (visit). Otherwise the day's candidates to choose from. */
  placeId: string | null;
  candidateIds: string[];
}

/** Lunch days, newest first: days with a visit, or a recommendation card. Today counts after feedback time. */
function lunchDays(db: DB, team: Team, now: Date): Map<DateStr, PendingAsk> {
  const clock = localClock(team.timezone, now);
  const feedbackTime = feedbackTimeOf(resolveTeamSettings(team.settings));
  const since = addDays(clock.date, -PENDING_DAYS);
  const days = new Map<DateStr, PendingAsk>();
  const counts = (date: string) =>
    date < clock.date || (date === clock.date && clock.time >= feedbackTime);

  const sessions = db
    .select()
    .from(dailySessions)
    .where(and(eq(dailySessions.teamId, team.id), gte(dailySessions.date, since)))
    .all();
  for (const s of sessions)
    if (counts(s.date) && s.candidates.length)
      days.set(s.date as DateStr, {
        date: s.date as DateStr,
        placeId: s.confirmedPlaceId,
        candidateIds: s.candidates.map((c) => c.placeId),
      });
  const visitRows = db
    .select()
    .from(visits)
    .where(and(eq(visits.teamId, team.id), gte(visits.date, since)))
    .all();
  for (const v of visitRows)
    if (counts(v.date))
      days.set(v.date as DateStr, {
        date: v.date as DateStr,
        placeId: v.placeId,
        candidateIds: days.get(v.date as DateStr)?.candidateIds ?? [],
      });
  return new Map([...days.entries()].sort(([a], [b]) => (a < b ? 1 : -1)));
}

function closedDates(db: DB, team: Team, memberId: string, since: string): Set<string> {
  const closed = new Set<string>();
  for (const f of db
    .select({ date: feedback.date })
    .from(feedback)
    .where(and(eq(feedback.memberId, memberId), gte(feedback.date, since)))
    .all())
    closed.add(f.date);
  for (const d of db
    .select({ date: feedbackDeclines.date })
    .from(feedbackDeclines)
    .where(
      and(
        eq(feedbackDeclines.teamId, team.id),
        eq(feedbackDeclines.memberId, memberId),
        gte(feedbackDeclines.date, since),
      ),
    )
    .all())
    closed.add(d.date);
  for (const s of db
    .select({ date: dailySessions.date, skipped: dailySessions.skippedMemberIds })
    .from(dailySessions)
    .where(and(eq(dailySessions.teamId, team.id), gte(dailySessions.date, since)))
    .all())
    if (s.skipped.includes(memberId)) closed.add(s.date);
  return closed;
}

/** Open feedback asks of one member, newest first. */
export function pendingFeedback(db: DB, team: Team, member: Member, now: Date): PendingAsk[] {
  if (member.deactivatedAt) return [];
  const days = lunchDays(db, team, now);
  if (days.size === 0) return [];
  const oldest = [...days.keys()].at(-1)!;
  const closed = closedDates(db, team, member.id, oldest);
  return [...days.values()].filter((d) => !closed.has(d.date));
}

/** The member rated (any place) or declined that day. */
export function feedbackClosed(db: DB, teamId: string, memberId: string, date: string): boolean {
  const rated = db
    .select({ id: feedback.id })
    .from(feedback)
    .where(and(eq(feedback.memberId, memberId), eq(feedback.date, date)))
    .get();
  if (rated) return true;
  return Boolean(
    db
      .select({ d: feedbackDeclines.date })
      .from(feedbackDeclines)
      .where(
        and(
          eq(feedbackDeclines.teamId, teamId),
          eq(feedbackDeclines.memberId, memberId),
          eq(feedbackDeclines.date, date),
        ),
      )
      .get(),
  );
}

/** Whether `member` still owes feedback for `date`. */
export function isPending(db: DB, team: Team, member: Member, date: string, now: Date): boolean {
  return pendingFeedback(db, team, member, now).some((p) => p.date === date);
}

export function declineFeedback(
  db: DB,
  o: { teamId: string; memberId: string; date: string; source: string; now: Date },
): boolean {
  const res = db
    .insert(feedbackDeclines)
    .values({
      teamId: o.teamId,
      memberId: o.memberId,
      date: o.date,
      source: o.source,
      createdAt: o.now,
    })
    .onConflictDoNothing()
    .run();
  return res.changes > 0;
}

export function undoDecline(db: DB, teamId: string, memberId: string, date: string): void {
  db.delete(feedbackDeclines)
    .where(
      and(
        eq(feedbackDeclines.teamId, teamId),
        eq(feedbackDeclines.memberId, memberId),
        eq(feedbackDeclines.date, date),
      ),
    )
    .run();
}

/** Today's team feedback in one line's worth of numbers, for the Slack card (no individual answers). */
export function feedbackSummary(
  db: DB,
  teamId: string,
  date: string,
): { responses: number; average: number | null; tags: [string, number][] } | null {
  const rows = db
    .select()
    .from(feedback)
    .where(and(eq(feedback.teamId, teamId), eq(feedback.date, date)))
    .all();
  if (rows.length === 0) return null;
  const ratings = rows.map((r) => r.rating).filter((x): x is number => x !== null);
  const tags = new Map<string, number>();
  for (const r of rows)
    for (const a of r.aspects) {
      const label = aspectLabel(a);
      tags.set(label, (tags.get(label) ?? 0) + 1);
    }
  return {
    responses: new Set(rows.map((r) => r.memberId)).size,
    average: ratings.length ? ratings.reduce((a, b) => a + b, 0) / ratings.length : null,
    tags: [...tags.entries()].sort((a, b) => b[1] - a[1]),
  };
}
