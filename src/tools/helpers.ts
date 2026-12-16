import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { addDays, type DateStr, isDateStr, todayIn } from "../core";
import { genreLabel } from "../domain/genres";
import { errors as E } from "../messages/errors";
import { sameName, teamMembers } from "../services/members";
import { placeDistance, representativePrice } from "../services/places";
import { type Member, type Place, places, type Team, teams } from "../store/schema";
import { type ToolContext, ToolError } from "./types";

export const placeIdField = z
  .string()
  .describe("Place ID, as returned by search_places, list_places or get_today");
export const dateField = z
  .string()
  .optional()
  .describe("today | yesterday | YYYY-MM-DD in the team time zone. Defaults to today.");

export const teammateField = z
  .string()
  .min(1)
  .describe("A teammate's name, member ID or Slack mention (<@U…>); 'me' for the caller");

/** An active teammate by ID, name, Slack mention/ID, or "me". */
export function lookupMember(ctx: ToolContext, query: string): Member {
  const all = teamMembers(ctx.db, ctx.actor.teamId);
  const q = query.trim().replace(/^@/, "");
  if (/^(me|나|저|본인)$/i.test(q)) {
    const self = all.find((m) => m.id === ctx.actor.memberId);
    if (self) return self;
  }
  const slackId =
    /^<@([A-Z0-9_]+)(?:\|[^>]*)?>$/.exec(q)?.[1] ?? (/^U[A-Z0-9_]{5,}$/.test(q) ? q : null);
  const plain = q.replace(/\s*(님|씨)$/, "");
  const hit =
    all.find((m) => m.id === q) ??
    (slackId ? all.find((m) => m.slackUserId === slackId) : undefined) ??
    all.find((m) => m.name === plain) ??
    all.find((m) => sameName(m.name, plain));
  if (!hit)
    throw new ToolError("not_found", E.teammateNotFound(query), {
      members: all.map((m) => m.name),
    });
  return hit;
}

export function getTeam(ctx: ToolContext): Team {
  const team = ctx.db.select().from(teams).where(eq(teams.id, ctx.actor.teamId)).get();
  if (!team) throw new ToolError("not_found", E.teamNotFound);
  return team;
}

export function today(ctx: ToolContext, team: Team = getTeam(ctx)): DateStr {
  return todayIn(team.timezone, ctx.now);
}

export function resolveDate(
  ctx: ToolContext,
  value: string | undefined,
  team: Team = getTeam(ctx),
): DateStr {
  const t = today(ctx, team);
  if (!value || value === "today" || value === "오늘") return t;
  if (value === "yesterday" || value === "어제") return addDays(t, -1);
  if (isDateStr(value)) return value;
  throw new ToolError("invalid_input", E.badDate(value));
}

export function requirePlace(
  ctx: ToolContext,
  id: string,
  opts: { includeRemoved?: boolean } = {},
): Place {
  const place = ctx.db
    .select()
    .from(places)
    .where(and(eq(places.id, id), eq(places.teamId, ctx.actor.teamId)))
    .get();
  if (!place) throw new ToolError("not_found", E.placeNotFound(id));
  if (place.removedAt && !opts.includeRemoved) {
    throw new ToolError("not_found", E.placeRemoved(place.name));
  }
  return place;
}

export interface PlaceView {
  id: string;
  name: string;
  aliases: string[];
  genre: string;
  genreLabel: string;
  distanceM: number | null;
  price: number | null;
  priceMin: number | null;
  priceMax: number | null;
  address: string | null;
  hours: string | null;
  note: string | null;
  source: string;
  removed: boolean;
}

export function placeView(p: Place, team: Team): PlaceView {
  return {
    id: p.id,
    name: p.name,
    aliases: p.aliases,
    genre: p.genre,
    genreLabel: genreLabel(p.genre),
    distanceM: placeDistance(p, team),
    price: representativePrice(p),
    priceMin: p.priceMin,
    priceMax: p.priceMax,
    address: p.address,
    hours: p.hours,
    note: p.note,
    source: p.source,
    removed: p.removedAt !== null,
  };
}
