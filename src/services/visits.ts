import { and, eq } from "drizzle-orm";
import type { DateStr } from "../core";
import { newId } from "../domain/ids";
import type { DB } from "../store/db";
import { type DailySession, dailySessions, type Visit, visits } from "../store/schema";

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
