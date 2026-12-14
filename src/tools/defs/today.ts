import { and, eq } from "drizzle-orm";
import { z } from "zod";
import {
  type Constraints,
  type Pick as CorePick,
  type RecommendResult,
  randomSeed,
  recommend,
  scorePlaces,
} from "../../core";
import { GENRE_IDS } from "../../domain/genres";
import { resolveTeamSettings } from "../../domain/settings";
import { placesByIds } from "../../services/places";
import {
  buildScoreInput,
  getSession,
  openToday,
  participants,
  rerollToday,
  teamMembers,
} from "../../services/recommendation";
import { ensureSession, restoreVisit, upsertVisit } from "../../services/visits";
import {
  type DailySession,
  dailySessions,
  feedback,
  type Team,
  type Visit,
} from "../../store/schema";
import {
  getTeam,
  lookupMember,
  placeIdField,
  placeView,
  requirePlace,
  teammateField,
  today,
} from "../helpers";
import { defineTool, ok, type ToolContext } from "../types";
import { pendingView } from "./feedback";

const constraintsInput = {
  exclude_genres: z
    .array(z.enum(GENRE_IDS))
    .optional()
    .describe("Genres to leave out, e.g. ['chinese']"),
  include_genres: z.array(z.enum(GENRE_IDS)).optional().describe("Only these genres"),
  max_distance: z.number().positive().optional().describe("Meters"),
  price_max: z.number().int().positive().optional().describe("KRW"),
};

function toConstraints(i: {
  exclude_genres?: string[];
  include_genres?: string[];
  max_distance?: number;
  price_max?: number;
}): Constraints {
  return {
    excludeGenres: i.exclude_genres,
    includeGenres: i.include_genres,
    maxDistance: i.max_distance,
    maxPrice: i.price_max,
  };
}

function picksView(ctx: ToolContext, team: Team, result: RecommendResult) {
  const byId = placesByIds(
    ctx.db,
    result.picks.map((p) => p.place.id),
  );
  return result.picks.map((p: CorePick) => ({
    place: placeView(byId.get(p.place.id)!, team),
    slot: p.slot,
    probability: p.probability,
    reasons: p.reasons,
  }));
}

export interface TodayView {
  date: string;
  opened: boolean;
  candidates: { place: ReturnType<typeof placeView>; slot: string; probability: number }[];
  confirmed: { place: ReturnType<typeof placeView>; by: string | null } | null;
  skipped: string[];
  iSkipped: boolean;
  feedbackCount: number;
  myFeedbackGiven: boolean;
  myPendingFeedback: ReturnType<typeof pendingView>;
}

function todayView(
  ctx: ToolContext,
  team: Team,
  date: string,
  session: DailySession | null,
): TodayView {
  const names = new Map(
    teamMembers(ctx.db, team.id, { includeInactive: true }).map((m) => [m.id, m.name]),
  );
  const ids = [
    ...(session?.candidates.map((c) => c.placeId) ?? []),
    ...(session?.confirmedPlaceId ? [session.confirmedPlaceId] : []),
  ];
  const byId = placesByIds(ctx.db, ids);
  const fb = ctx.db
    .select({ memberId: feedback.memberId })
    .from(feedback)
    .where(and(eq(feedback.teamId, team.id), eq(feedback.date, date)))
    .all();
  return {
    date,
    opened: session !== null && session.candidates.length > 0,
    candidates: (session?.candidates ?? []).map((c) => ({
      place: placeView(byId.get(c.placeId)!, team),
      slot: c.slot,
      probability: c.probability,
    })),
    confirmed: session?.confirmedPlaceId
      ? {
          place: placeView(byId.get(session.confirmedPlaceId)!, team),
          by: session.confirmedBy ? (names.get(session.confirmedBy) ?? null) : null,
        }
      : null,
    skipped: (session?.skippedMemberIds ?? []).map((id) => names.get(id) ?? id),
    iSkipped: session?.skippedMemberIds.includes(ctx.actor.memberId) ?? false,
    feedbackCount: new Set(fb.map((f) => f.memberId)).size,
    myFeedbackGiven: fb.some((f) => f.memberId === ctx.actor.memberId),
    myPendingFeedback: pendingView(ctx, team),
  };
}

export const getTodayTool = defineTool({
  name: "get_today",
  description:
    "Today's lunch state: recommended candidates, the confirmed place and who confirmed it, " +
    "who skipped, how many members gave feedback (summary only), and myPendingFeedback: lunches the caller " +
    "has not rated yet (use it when the user talks about lunch or feedback; never nag about it).",
  input: z.object({}),
  effect: "read",
  handler: (ctx) => {
    const team = getTeam(ctx);
    const date = today(ctx, team);
    return ok(todayView(ctx, team, date, getSession(ctx.db, team.id, date)));
  },
});

export const openTodayTool = defineTool({
  name: "open_today",
  description:
    "Creates today's recommendation card (normally done by the scheduler at lunch time). " +
    "Does nothing if today's card already exists.",
  input: z.object({ seed: z.number().int().min(0).optional() }),
  effect: "write",
  handler: (ctx, input) => {
    const team = getTeam(ctx);
    const date = today(ctx, team);
    const { session, created, result } = openToday(ctx.db, team, date, input.seed ?? randomSeed());
    return ok({
      created,
      today: todayView(ctx, team, date, session),
      picks: result ? picksView(ctx, team, result) : null,
    });
  },
});

export const recommendTool = defineTool({
  name: "recommend",
  description:
    "Ad-hoc recommendation with optional constraints. Does not change today's card " +
    "(use reroll_today for that).",
  input: z.object({
    count: z.number().int().min(1).max(10).optional(),
    ...constraintsInput,
    seed: z.number().int().min(0).optional(),
  }),
  effect: "read",
  handler: (ctx, input) => {
    const team = getTeam(ctx);
    const date = today(ctx, team);
    const settings = resolveTeamSettings(team.settings);
    const session = getSession(ctx.db, team.id, date);
    const seed = input.seed ?? randomSeed();
    const result = recommend({
      ...buildScoreInput(
        ctx.db,
        team,
        date,
        participants(ctx.db, team, session),
        toConstraints(input),
      ),
      count: input.count ?? settings.recommendCount,
      exploreSlots: 0,
      seed,
    });
    return ok({ seed, eligibleCount: result.eligibleCount, picks: picksView(ctx, team, result) });
  },
});

export const explainTool = defineTool({
  name: "explain_recommendation",
  description:
    "Explains why a place is (or is not) likely to be recommended today: score factors, cooldowns and probability.",
  input: z.object({ place_id: placeIdField }),
  effect: "read",
  handler: (ctx, { place_id }) => {
    const team = getTeam(ctx);
    const place = requirePlace(ctx, place_id);
    const date = today(ctx, team);
    const session = getSession(ctx.db, team.id, date);
    const result = scorePlaces(
      buildScoreInput(ctx.db, team, date, participants(ctx.db, team, session)),
    );
    const hit = result.eligible.find((e) => e.place.id === place.id);
    const miss = result.excluded.find((e) => e.place.id === place.id);
    const rank = hit
      ? [...result.eligible].sort((a, b) => b.probability - a.probability).indexOf(hit) + 1
      : null;
    return ok({
      place: placeView(place, team),
      eligible: Boolean(hit),
      excludedReason: miss?.reason ?? null,
      probability: hit?.probability ?? 0,
      rank,
      eligibleCount: result.eligible.length,
      factors: hit?.factors ?? null,
      explore: hit?.explore ?? false,
    });
  },
});

export const rerollTodayTool = defineTool({
  name: "reroll_today",
  description:
    "Replaces today's candidates with new ones, never repeating places already shown today. " +
    "Accepts constraints such as exclude_genres for requests like '중식 말고 다시'.",
  input: z.object({ ...constraintsInput, seed: z.number().int().min(0).optional() }),
  effect: "write",
  handler: (ctx, input) => {
    const team = getTeam(ctx);
    const date = today(ctx, team);
    let session = getSession(ctx.db, team.id, date);
    if (!session || session.candidates.length === 0) {
      if (session) ctx.db.delete(dailySessions).where(eq(dailySessions.id, session.id)).run();
      session = openToday(ctx.db, team, date).session;
    }
    const before = {
      candidates: session.candidates,
      shownPlaceIds: session.shownPlaceIds,
      seed: session.seed,
    };
    const { session: updated, result } = rerollToday(
      ctx.db,
      team,
      session,
      toConstraints(input),
      input.seed,
    );
    return ok(
      { today: todayView(ctx, team, date, updated), picks: picksView(ctx, team, result) },
      { sessionId: updated.id, before },
    );
  },
  undo: (
    ctx,
    data: {
      sessionId: string;
      before: Pick<DailySession, "candidates" | "shownPlaceIds" | "seed">;
    },
  ) => {
    ctx.db.update(dailySessions).set(data.before).where(eq(dailySessions.id, data.sessionId)).run();
  },
});

export const confirmChoiceTool = defineTool({
  name: "confirm_choice",
  description:
    "Confirms where the team goes today. Any member can do it: a card button, '오늘은 OO 감', or just a place name. " +
    "Calling it again changes the choice. The confirmed place becomes today's team visit.",
  input: z.object({ place_id: placeIdField }),
  effect: "write",
  handler: (ctx, { place_id }) => {
    const team = getTeam(ctx);
    const place = requirePlace(ctx, place_id);
    const date = today(ctx, team);
    const session = ensureSession(ctx.db, team.id, date, getSession(ctx.db, team.id, date));
    const undo = ctx.db.transaction(() => {
      const prevVisit = upsertVisit(ctx.db, {
        teamId: team.id,
        date,
        placeId: place.id,
        basis: "confirm",
        memberId: ctx.actor.memberId,
        now: ctx.now,
      });
      ctx.db
        .update(dailySessions)
        .set({ confirmedPlaceId: place.id, confirmedBy: ctx.actor.memberId })
        .where(eq(dailySessions.id, session.id))
        .run();
      return {
        sessionId: session.id,
        date,
        prevConfirmed: session.confirmedPlaceId,
        prevBy: session.confirmedBy,
        prevVisit,
      };
    });
    return ok(
      {
        date,
        confirmed: placeView(place, team),
        by: ctx.actor.name,
        changedFrom: undo.prevConfirmed,
      },
      undo,
    );
  },
  undo: (
    ctx,
    data: {
      sessionId: string;
      date: string;
      prevConfirmed: string | null;
      prevBy: string | null;
      prevVisit: Visit | null;
    },
  ) => {
    ctx.db
      .update(dailySessions)
      .set({ confirmedPlaceId: data.prevConfirmed, confirmedBy: data.prevBy })
      .where(eq(dailySessions.id, data.sessionId))
      .run();
    restoreVisit(ctx.db, ctx.actor.teamId, data.date, data.prevVisit);
  },
});

export const skipTodayTool = defineTool({
  name: "skip_today",
  description:
    "Marks the caller, or a named teammate, as not joining team lunch today (e.g. '오늘 도시락', " +
    "'지수님은 오늘 같이 안 먹어요'). They are left out of today's ranking and out of today's team visit.",
  input: z.object({ member: teammateField.optional() }),
  effect: "write",
  handler: (ctx, input) => {
    const team = getTeam(ctx);
    const date = today(ctx, team);
    const who = input.member ? lookupMember(ctx, input.member) : null;
    const memberId = who?.id ?? ctx.actor.memberId;
    const session = ensureSession(ctx.db, team.id, date, getSession(ctx.db, team.id, date));
    const already = session.skippedMemberIds.includes(memberId);
    if (!already) {
      ctx.db
        .update(dailySessions)
        .set({ skippedMemberIds: [...session.skippedMemberIds, memberId] })
        .where(eq(dailySessions.id, session.id))
        .run();
    }
    return ok(
      {
        date,
        skipped: true,
        member: who && who.id !== ctx.actor.memberId ? who.name : null,
      },
      { sessionId: session.id, memberId, added: !already },
    );
  },
  undo: (ctx, data: { sessionId: string; memberId?: string; added?: boolean }) => {
    if (data.added === false) return;
    const memberId = data.memberId ?? ctx.actor.memberId;
    const s = ctx.db.select().from(dailySessions).where(eq(dailySessions.id, data.sessionId)).get();
    if (!s) return;
    ctx.db
      .update(dailySessions)
      .set({ skippedMemberIds: s.skippedMemberIds.filter((id) => id !== memberId) })
      .where(eq(dailySessions.id, s.id))
      .run();
  },
});
