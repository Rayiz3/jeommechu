import { and, desc, eq, gte } from "drizzle-orm";
import { z } from "zod";
import { addDays, type DateStr } from "../../core";
import { aspectLabel, aspectSchema } from "../../domain/aspects";
import { newId } from "../../domain/ids";
import { placesByIds } from "../../services/places";
import { getVisit, restoreVisit, upsertVisit } from "../../services/visits";
import { type Feedback, feedback, places, type Visit, visits } from "../../store/schema";
import {
  dateField,
  getTeam,
  placeIdField,
  placeView,
  requirePlace,
  resolveDate,
  today,
} from "../helpers";
import { defineTool, ok, ToolError } from "../types";

export const periodField = z.enum(["7d", "30d", "90d", "365d", "all"]).default("30d");

export function periodStart(period: z.output<typeof periodField>, t: DateStr): DateStr {
  return period === "all" ? "0000-01-01" : addDays(t, -Number.parseInt(period, 10));
}

export const reportVisitTool = defineTool({
  name: "report_visit",
  description:
    "Records where the team actually ate on a day, replacing that day's visit (e.g. a correction: " +
    "'아니 오늘 OO 말고 XX 갔어'). Drives cooldowns.",
  input: z.object({ place_id: placeIdField, date: dateField }),
  effect: "write",
  handler: (ctx, input) => {
    const team = getTeam(ctx);
    const place = requirePlace(ctx, input.place_id);
    const date = resolveDate(ctx, input.date, team);
    const previous = upsertVisit(ctx.db, {
      teamId: team.id,
      date,
      placeId: place.id,
      basis: "report",
      memberId: ctx.actor.memberId,
      now: ctx.now,
    });
    return ok(
      { date, place: placeView(place, team), replaced: previous?.placeId ?? null },
      { date, previous },
    );
  },
  undo: (ctx, data: { date: string; previous: Visit | null }) => {
    restoreVisit(ctx.db, ctx.actor.teamId, data.date, data.previous);
  },
});

export const submitFeedbackTool = defineTool({
  name: "submit_feedback",
  description:
    "Saves the caller's feedback on a place for a day: rating 1-5 and/or aspects (taste, price, portion, wait, ...). " +
    "Submitting again for the same place and day overwrites it. If no team visit is known for that day, " +
    "the place is recorded as the visit.",
  input: z
    .object({
      place_id: placeIdField,
      date: dateField,
      rating: z.number().int().min(1).max(5).optional(),
      aspects: z.array(aspectSchema).max(10).optional(),
      note: z.string().max(500).optional(),
    })
    .refine((v) => v.rating !== undefined || (v.aspects?.length ?? 0) > 0 || v.note, {
      message: "rating, aspects, note 중 하나는 필요해요.",
    }),
  effect: "write",
  handler: (ctx, input) => {
    const team = getTeam(ctx);
    const place = requirePlace(ctx, input.place_id);
    const date = resolveDate(ctx, input.date, team);
    if (date > today(ctx, team))
      throw new ToolError("invalid_input", "미래 날짜에는 피드백을 남길 수 없어요.");

    return ctx.db.transaction(() => {
      const previous =
        ctx.db
          .select()
          .from(feedback)
          .where(
            and(
              eq(feedback.memberId, ctx.actor.memberId),
              eq(feedback.placeId, place.id),
              eq(feedback.date, date),
            ),
          )
          .get() ?? null;
      const values = {
        rating: input.rating ?? null,
        aspects: input.aspects ?? [],
        note: input.note ?? null,
        source: ctx.source,
      };
      if (previous) {
        ctx.db
          .update(feedback)
          .set({ ...values, updatedAt: ctx.now })
          .where(eq(feedback.id, previous.id))
          .run();
      } else {
        ctx.db
          .insert(feedback)
          .values({
            id: newId("f"),
            teamId: team.id,
            memberId: ctx.actor.memberId,
            placeId: place.id,
            date,
            ...values,
            createdAt: ctx.now,
          })
          .run();
      }
      let visitRecorded = false;
      if (!getVisit(ctx.db, team.id, date)) {
        upsertVisit(ctx.db, {
          teamId: team.id,
          date,
          placeId: place.id,
          basis: "feedback",
          memberId: ctx.actor.memberId,
          now: ctx.now,
        });
        visitRecorded = true;
      }
      return ok(
        { date, place: placeView(place, team), overwritten: previous !== null, visitRecorded },
        { date, placeId: place.id, previous, visitRecorded },
      );
    });
  },
  undo: (
    ctx,
    data: { date: string; placeId: string; previous: Feedback | null; visitRecorded: boolean },
  ) => {
    ctx.db
      .delete(feedback)
      .where(
        and(
          eq(feedback.memberId, ctx.actor.memberId),
          eq(feedback.placeId, data.placeId),
          eq(feedback.date, data.date),
        ),
      )
      .run();
    if (data.previous) {
      ctx.db
        .insert(feedback)
        .values({
          ...data.previous,
          createdAt: new Date(data.previous.createdAt),
          updatedAt: data.previous.updatedAt ? new Date(data.previous.updatedAt) : null,
        })
        .run();
    }
    if (data.visitRecorded) restoreVisit(ctx.db, ctx.actor.teamId, data.date, null);
  },
});

export const getTeamFeedbackTool = defineTool({
  name: "get_team_feedback",
  description:
    "Summary of the team's feedback for a day: response count, average rating and tag counts per place. " +
    "Individual answers are never revealed.",
  input: z.object({ date: dateField }),
  effect: "read",
  handler: (ctx, input) => {
    const team = getTeam(ctx);
    const date = resolveDate(ctx, input.date, team);
    const rows = ctx.db
      .select()
      .from(feedback)
      .where(and(eq(feedback.teamId, team.id), eq(feedback.date, date)))
      .all();
    const byId = placesByIds(ctx.db, [...new Set(rows.map((r) => r.placeId))]);
    const groups = new Map<string, Feedback[]>();
    for (const r of rows) groups.set(r.placeId, [...(groups.get(r.placeId) ?? []), r]);
    const summary = [...groups.entries()].map(([placeId, list]) => {
      const ratings = list.map((f) => f.rating).filter((x): x is number => x !== null);
      const tags: Record<string, number> = {};
      for (const f of list)
        for (const a of f.aspects) tags[aspectLabel(a)] = (tags[aspectLabel(a)] ?? 0) + 1;
      return {
        place: placeView(byId.get(placeId)!, team),
        responses: new Set(list.map((f) => f.memberId)).size,
        averageRating: ratings.length ? ratings.reduce((a, b) => a + b, 0) / ratings.length : null,
        tags,
      };
    });
    return ok({ date, responses: new Set(rows.map((r) => r.memberId)).size, places: summary });
  },
});

export const getHistoryTool = defineTool({
  name: "get_history",
  description: "Visit history of the team (scope=team) or the caller's own feedback (scope=me).",
  input: z.object({ scope: z.enum(["team", "me"]).default("team"), period: periodField }),
  effect: "read",
  handler: (ctx, input) => {
    const team = getTeam(ctx);
    const since = periodStart(input.period, today(ctx, team));
    if (input.scope === "team") {
      const rows = ctx.db
        .select({
          date: visits.date,
          basis: visits.basis,
          placeId: visits.placeId,
          name: places.name,
          genre: places.genre,
        })
        .from(visits)
        .innerJoin(places, eq(places.id, visits.placeId))
        .where(and(eq(visits.teamId, team.id), gte(visits.date, since)))
        .orderBy(desc(visits.date))
        .all();
      return ok({ scope: "team" as const, visits: rows, feedback: [] });
    }
    const rows = ctx.db
      .select({
        date: feedback.date,
        placeId: feedback.placeId,
        name: places.name,
        genre: places.genre,
        rating: feedback.rating,
        aspects: feedback.aspects,
        note: feedback.note,
      })
      .from(feedback)
      .innerJoin(places, eq(places.id, feedback.placeId))
      .where(and(eq(feedback.memberId, ctx.actor.memberId), gte(feedback.date, since)))
      .orderBy(desc(feedback.date))
      .all();
    return ok({ scope: "me" as const, visits: [], feedback: rows });
  },
});
