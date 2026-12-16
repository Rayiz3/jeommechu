import { and, eq, gte, inArray, isNull } from "drizzle-orm";
import { addDays, type CorePlace, type DateStr, dayDiff } from "../core";
import { SHARED_SIGNAL_ASPECTS } from "../domain/aspects";
import { genreLabel } from "../domain/genres";
import type { DB } from "../store/db";
import { feedback, type Place, places, type Team } from "../store/schema";
import { haversineM } from "./geo";
import { matchScore } from "./search";

/** Representative price: manual range midpoint, or whichever bound is known. */
export function representativePrice(p: Pick<Place, "priceMin" | "priceMax">): number | null {
  if (p.priceMin !== null && p.priceMax !== null) return Math.round((p.priceMin + p.priceMax) / 2);
  return p.priceMin ?? p.priceMax ?? null;
}

export function placeDistance(p: Place, team: Team): number | null {
  if (p.lat !== null && p.lng !== null && team.lat !== null && team.lng !== null) {
    return Math.round(haversineM(team.lat, team.lng, p.lat, p.lng));
  }
  return p.distanceM;
}

export function activePlaces(db: DB, teamId: string): Place[] {
  return db
    .select()
    .from(places)
    .where(and(eq(places.teamId, teamId), isNull(places.removedAt)))
    .all();
}

const SIGNAL_HALF_LIFE_DAYS = 90;

/** Decayed sum of price/wait feedback polarities per place (shared facts, DESIGN.md 4.9). */
export function aspectSignals(db: DB, teamId: string, today: DateStr): Map<string, number> {
  const rows = db
    .select({ placeId: feedback.placeId, date: feedback.date, aspects: feedback.aspects })
    .from(feedback)
    .where(and(eq(feedback.teamId, teamId), gte(feedback.date, addDays(today, -365))))
    .all();
  const out = new Map<string, number>();
  for (const r of rows) {
    const decay = 0.5 ** (Math.max(0, dayDiff(r.date, today)) / SIGNAL_HALF_LIFE_DAYS);
    for (const a of r.aspects) {
      if (SHARED_SIGNAL_ASPECTS.includes(a.aspect)) {
        out.set(r.placeId, (out.get(r.placeId) ?? 0) + a.polarity * decay);
      }
    }
  }
  return out;
}

export function toCorePlace(p: Place, team: Team, signals: Map<string, number>): CorePlace {
  return {
    id: p.id,
    name: p.name,
    genre: p.genre,
    distanceM: placeDistance(p, team),
    price: representativePrice(p),
    aspectSignal: signals.get(p.id) ?? 0,
  };
}

export interface SearchHit {
  place: Place;
  score: number;
}

/** Fuzzy search over the team's places by name, alias, genre label and category. */
export function searchPlaces(
  db: DB,
  teamId: string,
  query: string,
  opts: { includeRemoved?: boolean; limit?: number } = {},
): SearchHit[] {
  const rows = opts.includeRemoved
    ? db.select().from(places).where(eq(places.teamId, teamId)).all()
    : activePlaces(db, teamId);
  return rankPlaces(rows, query, opts.limit);
}

/** An exact alias, just below an exact name (100) so that a place really called that wins. */
export const ALIAS_EXACT = 99;

/** The same search over places already read, for several queries in a row. */
export function rankPlaces(rows: Place[], query: string, limit = 10): SearchHit[] {
  const hits: SearchHit[] = [];
  for (const place of rows) {
    if (place.id === query) {
      hits.push({ place, score: 1000 });
      continue;
    }
    const score = Math.max(
      matchScore(query, place.name),
      ...place.aliases.map((a) => Math.min(ALIAS_EXACT, matchScore(query, a))),
      matchScore(query, genreLabel(place.genre)) * 0.5,
      place.category ? matchScore(query, place.category) * 0.4 : 0,
    );
    if (score > 0) hits.push({ place, score });
  }
  hits.sort((a, b) => b.score - a.score || a.place.name.localeCompare(b.place.name));
  return hits.slice(0, limit);
}

export function placesByIds(db: DB, ids: string[]): Map<string, Place> {
  if (ids.length === 0) return new Map();
  const rows = db.select().from(places).where(inArray(places.id, ids)).all();
  return new Map(rows.map((p) => [p.id, p]));
}
