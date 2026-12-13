import { and, desc, eq, gt } from "drizzle-orm";
import { type DateStr, type Factors, scorePlaces, todayIn } from "../core";
import { aspectLabel } from "../domain/aspects";
import type { DB } from "../store/db";
import { bans, feedback, type Place, type Team, visits } from "../store/schema";
import { buildScoreInput, getSession, participants } from "./recommendation";

export interface PlaceDetail {
  teamRating: number | null;
  ratingCount: number;
  myAverage: number | null;
  visitCount: number;
  lastVisit: DateStr | null;
  bannedUntil: DateStr | null;
  tags: Record<string, number>;
  recommendation: { probability: number; factors: Factors } | { excludedReason: string } | null;
}

export function placeDetail(
  db: DB,
  team: Team,
  place: Place,
  memberId: string,
  now: Date,
): PlaceDetail {
  const today = todayIn(team.timezone, now);
  const fb = db
    .select()
    .from(feedback)
    .where(and(eq(feedback.teamId, team.id), eq(feedback.placeId, place.id)))
    .all();
  const rated = fb.filter((f) => f.rating !== null);
  const mine = rated.filter((f) => f.memberId === memberId);
  const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
  const tags: Record<string, number> = {};
  for (const f of fb)
    for (const a of f.aspects) tags[aspectLabel(a)] = (tags[aspectLabel(a)] ?? 0) + 1;

  const placeVisits = db
    .select({ date: visits.date })
    .from(visits)
    .where(and(eq(visits.teamId, team.id), eq(visits.placeId, place.id)))
    .orderBy(desc(visits.date))
    .all();
  const ban = db
    .select({ until: bans.until })
    .from(bans)
    .where(and(eq(bans.teamId, team.id), eq(bans.placeId, place.id), gt(bans.until, today)))
    .orderBy(desc(bans.until))
    .get();

  let recommendation: PlaceDetail["recommendation"] = null;
  if (!place.removedAt) {
    const session = getSession(db, team.id, today);
    const result = scorePlaces(buildScoreInput(db, team, today, participants(db, team, session)));
    const hit = result.eligible.find((e) => e.place.id === place.id);
    const miss = result.excluded.find((e) => e.place.id === place.id);
    recommendation = hit
      ? { probability: hit.probability, factors: hit.factors }
      : miss
        ? { excludedReason: miss.reason }
        : null;
  }

  return {
    teamRating: avg(rated.map((f) => f.rating!)),
    ratingCount: rated.length,
    myAverage: avg(mine.map((f) => f.rating!)),
    visitCount: placeVisits.length,
    lastVisit: placeVisits[0]?.date ?? null,
    bannedUntil: ban?.until ?? null,
    tags,
    recommendation,
  };
}
