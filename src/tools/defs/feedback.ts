import { and, desc, eq, gte } from "drizzle-orm";
import { z } from "zod";
import { addDays, type DateStr } from "../../core";
import { aspectLabel, aspectSchema } from "../../domain/aspects";
import { newId } from "../../domain/ids";
import { errors as E } from "../../messages/errors";
import {
  declineFeedback,
  isPending,
  PENDING_DAYS,
  pendingFeedback,
  undoDecline,
} from "../../services/feedback";
import { memberById } from "../../services/members";
import { placesByIds } from "../../services/places";
import { getSession } from "../../services/recommendation";
import {
  ensureSession,
  getVisit,
  restoreMemberVisit,
  restoreVisit,
  setMemberVisit,
  upsertVisit,
} from "../../services/visits";
import {
  dailySessions,
  type Feedback,
  feedback,
  type MemberVisit,
  places,
  type Visit,
  visits,
} from "../../store/schema";
import {
  dateField,
  getTeam,
  lookupMember,
  placeIdField,
  placeView,
  requirePlace,
  resolveDate,
  teammateField,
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
    "'아니 오늘 OO 말고 XX 갔어'). With `member`, records instead that this one person ate there " +
    "separately ('지수님은 따로 마라탕 먹었대', 'me' for the caller); that feeds only their own " +
    "cooldown. Drives cooldowns.",
  input: z.object({ place_id: placeIdField, date: dateField, member: teammateField.optional() }),
  effect: "write",
  handler: (ctx, input) => {
    const team = getTeam(ctx);
    const place = requirePlace(ctx, input.place_id);
    const date = resolveDate(ctx, input.date, team);
    if (date > today(ctx, team)) throw new ToolError("invalid_input", E.futureVisit);
    if (input.member) {
      const who = lookupMember(ctx, input.member);
      const previous = setMemberVisit(ctx.db, {
        teamId: team.id,
        memberId: who.id,
        placeId: place.id,
        date,
        reportedBy: ctx.actor.memberId,
        now: ctx.now,
      });
      // eating elsewhere today also means not joining today's team lunch
      let skippedSession: string | null = null;
      if (date === today(ctx, team)) {
        const session = ensureSession(ctx.db, team.id, date, getSession(ctx.db, team.id, date));
        if (!session.skippedMemberIds.includes(who.id)) {
          ctx.db
            .update(dailySessions)
            .set({ skippedMemberIds: [...session.skippedMemberIds, who.id] })
            .where(eq(dailySessions.id, session.id))
            .run();
          skippedSession = session.id;
        }
      }
      return ok(
        { date, place: placeView(place, team), member: who.name, personal: true },
        { personal: { memberId: who.id, date, previous, skippedSession } },
      );
    }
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
  undo: (
    ctx,
    data:
      | { date: string; previous: Visit | null }
      | {
          personal: {
            memberId: string;
            date: string;
            previous: MemberVisit | null;
            skippedSession?: string | null;
          };
        },
  ) => {
    if ("personal" in data) {
      const { memberId, date, previous, skippedSession } = data.personal;
      restoreMemberVisit(ctx.db, memberId, date, previous);
      const s = skippedSession
        ? ctx.db.select().from(dailySessions).where(eq(dailySessions.id, skippedSession)).get()
        : undefined;
      if (s)
        ctx.db
          .update(dailySessions)
          .set({ skippedMemberIds: s.skippedMemberIds.filter((id) => id !== memberId) })
          .where(eq(dailySessions.id, s.id))
          .run();
      return;
    }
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
      message: E.feedbackNeedsContent,
    }),
  effect: "write",
  handler: (ctx, input) => {
    const team = getTeam(ctx);
    const place = requirePlace(ctx, input.place_id);
    const date = resolveDate(ctx, input.date, team);
    if (date > today(ctx, team)) throw new ToolError("invalid_input", E.futureFeedback);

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

/** The caller's open feedback asks, with place views (shared by get_today). */
export function pendingView(ctx: Parameters<typeof getTeam>[0], team = getTeam(ctx)) {
  const me = memberById(ctx.db, team.id, ctx.actor.memberId);
  if (!me) return [];
  const asks = pendingFeedback(ctx.db, team, me, ctx.now);
  const byId = placesByIds(ctx.db, [
    ...new Set(asks.flatMap((a) => [...(a.placeId ? [a.placeId] : []), ...a.candidateIds])),
  ]);
  const view = (id: string) => {
    const p = byId.get(id);
    return p ? placeView(p, team) : null;
  };
  return asks.map((a) => ({
    date: a.date,
    place: a.placeId ? view(a.placeId) : null,
    candidates: a.placeId ? [] : a.candidateIds.map(view).filter((p) => p !== null),
  }));
}

export const getPendingFeedbackTool = defineTool({
  name: "get_pending_feedback",
  description:
    `Lunches from the last ${PENDING_DAYS} days the caller has not rated or declined yet, newest first. ` +
    "place is where the team went; if null, ask which of candidates they went to. " +
    "When the user wants to leave feedback, use it to find the day and place, then call submit_feedback " +
    "(place_id, date) or decline_feedback (date). Never nag users about unanswered feedback. " +
    "An answer from any channel (Slack, Claude, CLI) closes the ask.",
  input: z.object({}),
  effect: "read",
  handler: (ctx) => ok({ pending: pendingView(ctx) }),
});

export const declineFeedbackTool = defineTool({
  name: "decline_feedback",
  description:
    "The caller won't rate a day's lunch (didn't go, ate elsewhere alone, or just '패스'). " +
    "Closes that day's feedback ask in every channel. Does not change the team visit.",
  input: z.object({ date: dateField }),
  effect: "write",
  handler: (ctx, input) => {
    const team = getTeam(ctx);
    const date = resolveDate(ctx, input.date, team);
    const me = memberById(ctx.db, team.id, ctx.actor.memberId);
    const wasPending = me ? isPending(ctx.db, team, me, date, ctx.now) : false;
    const inserted = declineFeedback(ctx.db, {
      teamId: team.id,
      memberId: ctx.actor.memberId,
      date,
      source: ctx.source,
      now: ctx.now,
    });
    return ok({ date, wasPending }, { date, inserted });
  },
  undo: (ctx, data: { date: string; inserted: boolean }) => {
    if (data.inserted) undoDecline(ctx.db, ctx.actor.teamId, ctx.actor.memberId, data.date);
  },
});
