import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { addDays, type DateStr, isDateStr, todayIn } from "../core";
import { genreLabel } from "../domain/genres";
import { placeDistance, representativePrice } from "../services/places";
import { type Place, places, type Team, teams } from "../store/schema";
import { type ToolContext, ToolError } from "./types";

export const placeIdField = z
  .string()
  .describe("Place ID, as returned by search_places, list_places or get_today");
export const dateField = z
  .string()
  .optional()
  .describe("today | yesterday | YYYY-MM-DD in the team time zone. Defaults to today.");

export function getTeam(ctx: ToolContext): Team {
  const team = ctx.db.select().from(teams).where(eq(teams.id, ctx.actor.teamId)).get();
  if (!team) throw new ToolError("not_found", "팀을 찾을 수 없어요.");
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
  throw new ToolError("invalid_input", `날짜 형식이 아니에요: ${value}`);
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
  if (!place) throw new ToolError("not_found", `지점을 찾을 수 없어요: ${id}`);
  if (place.removedAt && !opts.includeRemoved) {
    throw new ToolError("not_found", `풀에서 제거된 지점이에요: ${place.name}`);
  }
  return place;
}

export interface PlaceView {
  id: string;
  name: string;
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
