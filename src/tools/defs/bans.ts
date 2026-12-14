import { and, eq, gt, isNull, or } from "drizzle-orm";
import { z } from "zod";
import { addDays } from "../../core";
import { newId } from "../../domain/ids";
import { errors as E } from "../../messages/errors";
import { teamMembers } from "../../services/members";
import { placesByIds } from "../../services/places";
import { type Ban, bans } from "../../store/schema";
import { getTeam, placeIdField, placeView, requirePlace, today } from "../helpers";
import { defineTool, ok, ToolError } from "../types";

export const banPlaceTool = defineTool({
  name: "ban_place",
  description:
    "Hides a place from recommendations for a number of days. scope=team hides it for everyone; " +
    "scope=me hides it only while the caller joins lunch. For permanent removal use remove_place.",
  input: z.object({
    place_id: placeIdField,
    days: z.number().int().min(1).max(365).default(14),
    scope: z.enum(["team", "me"]).default("team"),
    reason: z.string().max(200).optional(),
  }),
  effect: "write",
  handler: (ctx, input) => {
    const team = getTeam(ctx);
    const place = requirePlace(ctx, input.place_id);
    const until = addDays(today(ctx, team), input.days);
    const row = ctx.db
      .insert(bans)
      .values({
        id: newId("b"),
        teamId: team.id,
        placeId: place.id,
        memberId: input.scope === "me" ? ctx.actor.memberId : null,
        until,
        reason: input.reason ?? null,
        createdBy: ctx.actor.memberId,
        createdAt: ctx.now,
      })
      .returning()
      .get();
    return ok({ place: placeView(place, team), until, scope: input.scope }, { banId: row.id });
  },
  undo: (ctx, data: { banId: string }) => {
    ctx.db.delete(bans).where(eq(bans.id, data.banId)).run();
  },
});

export const unbanPlaceTool = defineTool({
  name: "unban_place",
  description: "Lifts the team ban and the caller's own ban on a place.",
  input: z.object({ place_id: placeIdField }),
  effect: "write",
  handler: (ctx, { place_id }) => {
    const team = getTeam(ctx);
    const place = requirePlace(ctx, place_id);
    const where = and(
      eq(bans.teamId, team.id),
      eq(bans.placeId, place.id),
      gt(bans.until, today(ctx, team)),
      or(isNull(bans.memberId), eq(bans.memberId, ctx.actor.memberId)),
    );
    const rows = ctx.db.select().from(bans).where(where).all();
    if (rows.length === 0) throw new ToolError("not_found", E.notBanned(place.name));
    ctx.db.delete(bans).where(where).run();
    return ok({ place: placeView(place, team), lifted: rows.length }, { rows });
  },
  undo: (ctx, data: { rows: Ban[] }) => {
    for (const r of data.rows)
      ctx.db
        .insert(bans)
        .values({ ...r, createdAt: new Date(r.createdAt) })
        .run();
  },
});

export const listBansTool = defineTool({
  name: "list_bans",
  description: "Active bans with their end dates.",
  input: z.object({}),
  effect: "read",
  handler: (ctx) => {
    const team = getTeam(ctx);
    const rows = ctx.db
      .select()
      .from(bans)
      .where(and(eq(bans.teamId, team.id), gt(bans.until, today(ctx, team))))
      .all();
    const byId = placesByIds(
      ctx.db,
      rows.map((r) => r.placeId),
    );
    const names = new Map(
      teamMembers(ctx.db, team.id, { includeInactive: true }).map((m) => [m.id, m.name]),
    );
    return ok(
      rows
        .sort((a, b) => a.until.localeCompare(b.until))
        .map((r) => ({
          place: placeView(byId.get(r.placeId)!, team),
          until: r.until,
          scope: r.memberId ? "member" : "team",
          member: r.memberId ? (names.get(r.memberId) ?? null) : null,
          reason: r.reason,
        })),
    );
  },
});
