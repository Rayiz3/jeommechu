import { and, eq } from "drizzle-orm";
import type { DateStr } from "../core";
import { newId } from "../domain/ids";
import type { DB } from "../store/db";
import {
  type DailySession,
  dailySessions,
  type MemberVisit,
  memberVisits,
  type Visit,
  visits,
} from "../store/schema";

export function getVisit(db: DB, teamId: string, date: DateStr): Visit | null {
  return (
    db
      .select()
      .from(visits)
      .where(and(eq(visits.teamId, teamId), eq(visits.date, date)))
      .get() ?? null
  );
}

/** Sets the team visit of a day (one per team per day). Returns the previous row for undo. */
export function upsertVisit(
  db: DB,
  v: {
    teamId: string;
    date: DateStr;
    placeId: string;
    basis: Visit["basis"];
    memberId: string;
    now: Date;
  },
): Visit | null {
  const previous = getVisit(db, v.teamId, v.date);
  if (previous) {
    db.update(visits)
      .set({ placeId: v.placeId, basis: v.basis, memberId: v.memberId, createdAt: v.now })
      .where(eq(visits.id, previous.id))
      .run();
  } else {
    db.insert(visits)
      .values({
        id: newId("v"),
        teamId: v.teamId,
        date: v.date,
        placeId: v.placeId,
        basis: v.basis,
        memberId: v.memberId,
        createdAt: v.now,
      })
      .run();
  }
  return previous;
}

/** Restores the visit of a day to a previous row, or deletes it when there was none. */
export function restoreVisit(db: DB, teamId: string, date: DateStr, previous: Visit | null): void {
  db.delete(visits)
    .where(and(eq(visits.teamId, teamId), eq(visits.date, date)))
    .run();
  if (previous) {
    db.insert(visits)
      .values({ ...previous, createdAt: new Date(previous.createdAt) })
      .run();
  }
}

/** One member's separate lunch on a day (one per member per day). Returns the previous row. */
export function setMemberVisit(
  db: DB,
  v: {
    teamId: string;
    memberId: string;
    placeId: string;
    date: DateStr;
    reportedBy: string;
    now: Date;
  },
): MemberVisit | null {
  const previous =
    db
      .select()
      .from(memberVisits)
      .where(and(eq(memberVisits.memberId, v.memberId), eq(memberVisits.date, v.date)))
      .get() ?? null;
  if (previous) {
    db.update(memberVisits)
      .set({ placeId: v.placeId, reportedBy: v.reportedBy, createdAt: v.now })
      .where(eq(memberVisits.id, previous.id))
      .run();
  } else {
    db.insert(memberVisits)
      .values({
        id: newId("mv"),
        teamId: v.teamId,
        memberId: v.memberId,
        placeId: v.placeId,
        date: v.date,
        reportedBy: v.reportedBy,
        createdAt: v.now,
      })
      .run();
  }
  return previous;
}

export function restoreMemberVisit(
  db: DB,
  memberId: string,
  date: string,
  previous: MemberVisit | null,
): void {
  db.delete(memberVisits)
    .where(and(eq(memberVisits.memberId, memberId), eq(memberVisits.date, date)))
    .run();
  if (previous)
    db.insert(memberVisits)
      .values({ ...previous, createdAt: new Date(previous.createdAt) })
      .run();
}

/** Today's session, creating an empty one (no recommendation) when a choice comes first. */
export function ensureSession(
  db: DB,
  teamId: string,
  date: DateStr,
  existing: DailySession | null,
): DailySession {
  if (existing) return existing;
  return db
    .insert(dailySessions)
    .values({ id: newId("s"), teamId, date, candidates: [], shownPlaceIds: [], seed: 0 })
    .returning()
    .get();
}
