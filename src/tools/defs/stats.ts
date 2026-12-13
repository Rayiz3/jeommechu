import { and, eq, gte, isNotNull } from "drizzle-orm";
import { z } from "zod";
import { aspectLabel } from "../../domain/aspects";
import { genreLabel } from "../../domain/genres";
import { activePlaces, placeDistance, representativePrice } from "../../services/places";
import { dailySessions, feedback, places, visits } from "../../store/schema";
import { getTeam, placeIdField, requirePlace, today } from "../helpers";
import { defineTool, ok } from "../types";
import { periodField, periodStart } from "./feedback";

const METRICS = [
  "visits_by_genre",
  "visits_by_place",
  "avg_rating",
  "spend_estimate",
  "avg_distance",
  "exploration_rate",
  "coverage",
  "top_rated",
  "tags",
] as const;

function avg(xs: number[]): number | null {
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
}

function countBy<T>(items: T[], key: (t: T) => string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const i of items) out[key(i)] = (out[key(i)] ?? 0) + 1;
  return Object.fromEntries(Object.entries(out).sort((a, b) => b[1] - a[1]));
}

export const getStatsTool = defineTool({
  name: "get_stats",
  description:
    "Statistics for the team, the caller (me) or one place over a period. Returns numbers only; " +
    "exploration_rate and coverage show whether recommendations are drifting toward a few places.",
  input: z.object({
    scope: z.enum(["team", "me", "place"]).default("team"),
    place_id: placeIdField.optional().describe("Required when scope=place"),
    period: periodField,
    metrics: z.array(z.enum(METRICS)).optional().describe("Defaults to all metrics"),
  }),
  effect: "read",
  handler: (ctx, input) => {
    const team = getTeam(ctx);
    const since = periodStart(input.period, today(ctx, team));
    const want = new Set(input.metrics ?? METRICS);
    const out: Record<string, unknown> = { scope: input.scope, period: input.period, since };
    const pool = activePlaces(ctx.db, team.id);

    const visitRows = ctx.db
      .select({ date: visits.date, placeId: visits.placeId, place: places })
      .from(visits)
      .innerJoin(places, eq(places.id, visits.placeId))
      .where(and(eq(visits.teamId, team.id), gte(visits.date, since)))
      .all()
      .filter((v) => input.scope !== "place" || v.placeId === input.place_id);

    const fbWhere = [eq(feedback.teamId, team.id), gte(feedback.date, since)];
    if (input.scope === "me") fbWhere.push(eq(feedback.memberId, ctx.actor.memberId));
    if (input.scope === "place") {
      const place = requirePlace(ctx, input.place_id ?? "", { includeRemoved: true });
      fbWhere.push(eq(feedback.placeId, place.id));
      out.place = { id: place.id, name: place.name };
    }
    const fbRows = ctx.db
      .select({
        rating: feedback.rating,
        aspects: feedback.aspects,
        placeId: feedback.placeId,
        place: places,
      })
      .from(feedback)
      .innerJoin(places, eq(places.id, feedback.placeId))
      .where(and(...fbWhere))
      .all();

    out.visitCount = visitRows.length;
    out.feedbackCount = fbRows.length;
    if (want.has("visits_by_genre"))
      out.visitsByGenre = countBy(visitRows, (v) => genreLabel(v.place.genre));
    if (want.has("visits_by_place")) {
      out.visitsByPlace = Object.entries(countBy(visitRows, (v) => v.place.name))
        .slice(0, 10)
        .map(([name, count]) => ({ name, count }));
    }
    if (want.has("avg_rating"))
      out.avgRating = avg(fbRows.map((f) => f.rating).filter((r): r is number => r !== null));
    if (want.has("spend_estimate")) {
      const prices = visitRows
        .map((v) => representativePrice(v.place))
        .filter((p): p is number => p !== null);
      out.spendEstimate = {
        perPersonTotal: prices.reduce((a, b) => a + b, 0),
        knownVisits: prices.length,
      };
    }
    if (want.has("avg_distance")) {
      out.avgDistanceM = avg(
        visitRows.map((v) => placeDistance(v.place, team)).filter((d): d is number => d !== null),
      );
    }
    if (want.has("tags")) {
      out.tags = countBy(
        fbRows.flatMap((f) => f.aspects),
        (a) => aspectLabel(a),
      );
    }
    if (want.has("top_rated") && input.scope !== "place") {
      const byPlace = new Map<string, { name: string; ratings: number[] }>();
      for (const f of fbRows) {
        if (f.rating === null) continue;
        const e = byPlace.get(f.placeId) ?? { name: f.place.name, ratings: [] };
        e.ratings.push(f.rating);
        byPlace.set(f.placeId, e);
      }
      out.topRated = [...byPlace.values()]
        .map((e) => ({ name: e.name, avg: avg(e.ratings)!, count: e.ratings.length }))
        .sort((a, b) => b.avg - a.avg || b.count - a.count)
        .slice(0, 5);
    }
    if (input.scope === "team" && (want.has("exploration_rate") || want.has("coverage"))) {
      const sessions = ctx.db
        .select()
        .from(dailySessions)
        .where(
          and(
            eq(dailySessions.teamId, team.id),
            gte(dailySessions.date, since),
            isNotNull(dailySessions.seed),
          ),
        )
        .all()
        .filter((s) => s.shownPlaceIds.length > 0);
      if (want.has("exploration_rate")) {
        out.explorationRate = sessions.length
          ? sessions.filter((s) => s.exploreUsed > 0).length / sessions.length
          : null;
      }
      if (want.has("coverage")) {
        const shown = new Set(sessions.flatMap((s) => s.shownPlaceIds));
        out.coverage = pool.length
          ? pool.filter((p) => shown.has(p.id)).length / pool.length
          : null;
        out.poolSize = pool.length;
      }
    }
    return ok(out);
  },
});
