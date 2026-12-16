import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { GENRE_IDS } from "../../domain/genres";
import { newId } from "../../domain/ids";
import { errors as E } from "../../messages/errors";
import { summaries } from "../../messages/tools";
import { placeDetail } from "../../services/detail";
import { activePlaces, searchPlaces } from "../../services/places";
import { nameKey } from "../../services/search";
import { type Place, places } from "../../store/schema";
import { getTeam, placeIdField, placeView, requirePlace } from "../helpers";
import { defineTool, ok, type ToolContext, ToolError } from "../types";

const genreField = z.enum(GENRE_IDS).describe(`Genre ID: ${GENRE_IDS.join(", ")}`);
/** `|` separates aliases in exported CSV files. */
const aliasField = z
  .string()
  .trim()
  .min(1)
  .max(40)
  .regex(/^[^|]+$/);
const MAX_ALIASES = 10;
const price = z.number().int().min(0).max(1_000_000);

const mapPlaceInput = z.object({
  source_id: z.string(),
  name: z.string(),
  category: z.string(),
  genre: genreField,
  lat: z.number(),
  lng: z.number(),
  address: z.string().nullable().optional(),
  url: z.string().nullable().optional(),
});

function requireMap(ctx: ToolContext) {
  if (!ctx.map) {
    throw new ToolError("unavailable", E.mapUnavailable);
  }
  return ctx.map;
}

export const searchPlacesTool = defineTool({
  name: "search_places",
  description:
    "Finds places in the team's pool by name, alias, genre or vague wording (typos and Korean initial consonants are OK). " +
    "Use it to turn phrases like '어제 그 국밥집' into a place ID before other tools.",
  input: z.object({
    query: z.string().min(1),
    include_removed: z.boolean().optional(),
    limit: z.number().int().min(1).max(30).optional(),
  }),
  effect: "read",
  handler: (ctx, input) => {
    const team = getTeam(ctx);
    const hits = searchPlaces(ctx.db, team.id, input.query, {
      includeRemoved: input.include_removed,
      limit: input.limit,
    });
    return ok(hits.map((h) => ({ ...placeView(h.place, team), match: h.score })));
  },
});

export const listPlacesTool = defineTool({
  name: "list_places",
  description: "Lists places in the pool with optional filters.",
  input: z.object({
    genre: genreField.optional(),
    max_distance: z.number().positive().optional(),
    price_max: price.optional(),
    sort: z.enum(["distance", "name", "price"]).optional(),
    include_removed: z.boolean().optional(),
    limit: z.number().int().min(1).max(500).optional(),
  }),
  effect: "read",
  handler: (ctx, input) => {
    const team = getTeam(ctx);
    const rows = input.include_removed
      ? ctx.db.select().from(places).where(eq(places.teamId, team.id)).all()
      : activePlaces(ctx.db, team.id);
    let views = rows.map((p) => placeView(p, team));
    if (input.genre) views = views.filter((v) => v.genre === input.genre);
    if (input.max_distance)
      views = views.filter((v) => v.distanceM !== null && v.distanceM <= input.max_distance!);
    if (input.price_max)
      views = views.filter((v) => v.price !== null && v.price <= input.price_max!);
    const sort = input.sort ?? "distance";
    const key = (v: (typeof views)[number]) =>
      sort === "name"
        ? 0
        : sort === "price"
          ? (v.price ?? Number.MAX_SAFE_INTEGER)
          : (v.distanceM ?? Number.MAX_SAFE_INTEGER);
    views.sort((a, b) => key(a) - key(b) || a.name.localeCompare(b.name));
    return ok({ total: views.length, places: views.slice(0, input.limit ?? 100) });
  },
});

export const searchMapTool = defineTool({
  name: "search_map",
  description:
    "Searches restaurants on the map provider (Kakao) near the team location, to add a place that is not in the pool yet.",
  input: z.object({ query: z.string().min(1) }),
  effect: "read",
  handler: async (ctx, { query }) => {
    const team = getTeam(ctx);
    const results = await requireMap(ctx).searchKeyword(query, team.lat, team.lng);
    return ok(
      results.map((r) => ({
        source_id: r.sourceId,
        name: r.name,
        category: r.category,
        genre: r.genre,
        lat: r.lat,
        lng: r.lng,
        address: r.address,
        url: r.url,
        distanceM: r.distanceM,
      })),
    );
  },
});

export const addPlaceInput = z
  .object({
    name: z.string().min(1).max(100).optional(),
    genre: genreField.optional(),
    price_min: price.optional(),
    price_max: price.optional(),
    distance_m: z
      .number()
      .int()
      .min(0)
      .max(50_000)
      .optional()
      .describe("Walking distance when coordinates are unknown"),
    address: z.string().max(200).optional(),
    lat: z.number().optional(),
    lng: z.number().optional(),
    hours: z.string().max(100).optional(),
    note: z.string().max(500).optional(),
    aliases: z
      .array(aliasField)
      .max(MAX_ALIASES)
      .optional()
      .describe("Other names the team uses for this place"),
    map: mapPlaceInput.optional().describe("A search_map result to import"),
    allow_duplicate: z.boolean().optional(),
  })
  .refine((v) => v.map || (v.name && v.genre), { message: E.needNameGenreOrMap });

function uniqueAliases(aliases: string[]): string[] {
  return [...new Map(aliases.map((a) => [nameKey(a), a] as const).reverse()).values()].reverse();
}

const isCalled = (p: Place, name: string) =>
  [p.name, ...p.aliases].some((n) => nameKey(n) === nameKey(name));

/** An alias must point to one place: refuses names and aliases other places already use. */
function requireFreeAliases(pool: Place[], aliases: string[], ownId?: string): void {
  for (const alias of aliases) {
    const other = pool.find((p) => p.id !== ownId && isCalled(p, alias));
    if (other) throw new ToolError("conflict", E.aliasTaken(alias, other.name, other.id));
  }
}

function newPlace(ctx: ToolContext, teamId: string, input: z.output<typeof addPlaceInput>) {
  return {
    id: newId("p"),
    teamId,
    name: input.name ?? input.map!.name,
    genre: input.genre ?? input.map!.genre,
    category: input.map?.category ?? null,
    aliases: uniqueAliases(input.aliases ?? []),
    lat: input.lat ?? input.map?.lat ?? null,
    lng: input.lng ?? input.map?.lng ?? null,
    address: input.address ?? input.map?.address ?? null,
    distanceM: input.distance_m ?? null,
    priceMin: input.price_min ?? null,
    priceMax: input.price_max ?? null,
    hours: input.hours ?? null,
    note: input.note ?? null,
    source: input.map ? ("kakao" as const) : ("manual" as const),
    sourceId: input.map?.source_id ?? null,
    sourceUrl: input.map?.url ?? null,
    createdAt: ctx.now,
  };
}

/** Undo of a bulk add. */
function removeAdded(ctx: ToolContext, placeIds: string[], reason: string): void {
  for (const id of placeIds) {
    try {
      ctx.db.delete(places).where(eq(places.id, id)).run();
    } catch {
      // referenced by visits/feedback: keep history, remove from the pool instead
      ctx.db
        .update(places)
        .set({ removedAt: ctx.now, removedReason: reason })
        .where(eq(places.id, id))
        .run();
    }
  }
}

export const addPlaceTool = defineTool({
  name: "add_place",
  description:
    "Adds a place to the pool, either from manual fields or from a search_map result (`map`). " +
    "Refuses likely duplicates unless allow_duplicate is true.",
  input: addPlaceInput,
  effect: "write",
  handler: (ctx, input) => {
    const team = getTeam(ctx);
    const name = input.name ?? input.map!.name;
    const pool = activePlaces(ctx.db, team.id);
    requireFreeAliases(pool, input.aliases ?? []);
    if (!input.allow_duplicate) {
      const existing = pool.find(
        (p) =>
          (input.map && p.source === "kakao" && p.sourceId === input.map.source_id) ||
          isCalled(p, name),
      );
      if (existing) {
        throw new ToolError("conflict", E.placeExists(existing.name, existing.id), {
          place: placeView(existing, team),
        });
      }
    }
    const row = ctx.db
      .insert(places)
      .values(newPlace(ctx, team.id, input))
      .returning()
      .get();
    return ok(placeView(row, team), { placeId: row.id });
  },
  undo: (ctx, data: { placeId: string }) => {
    ctx.db
      .update(places)
      .set({ removedAt: ctx.now, removedReason: "undo" })
      .where(eq(places.id, data.placeId))
      .run();
  },
});

export const addPlacesTool = defineTool({
  name: "add_places",
  description:
    "Adds many places at once, such as rows of a file. Places already in the pool are skipped. " +
    "Run with dry_run first to preview; the real run needs confirmation and is undone as a whole.",
  input: z.object({
    places: z.array(addPlaceInput).min(1).max(500),
    dry_run: z.boolean().default(false),
  }),
  effect: "write",
  confirm: (input) => !input.dry_run,
  summarize: (input) => summaries.addPlaces(input.places.length),
  handler: (ctx, input) => {
    const team = getTeam(ctx);
    const names = new Set<string>();
    const sourceIds = new Set<string>();
    for (const p of activePlaces(ctx.db, team.id)) {
      for (const n of [p.name, ...p.aliases]) names.add(nameKey(n));
      if (p.source === "kakao" && p.sourceId) sourceIds.add(p.sourceId);
    }
    const fresh: ReturnType<typeof newPlace>[] = [];
    const skipped: string[] = [];
    for (const item of input.places) {
      const row = newPlace(ctx, team.id, item);
      const known =
        names.has(nameKey(row.name)) || (row.sourceId !== null && sourceIds.has(row.sourceId));
      if (known && !item.allow_duplicate) {
        skipped.push(row.name);
        continue;
      }
      names.add(nameKey(row.name));
      if (row.sourceId) sourceIds.add(row.sourceId);
      fresh.push(row);
    }
    if (!input.dry_run)
      ctx.db.transaction((tx) => {
        for (const row of fresh) tx.insert(places).values(row).run();
      });
    return ok(
      { dryRun: input.dry_run, added: fresh.length, skipped },
      input.dry_run || fresh.length === 0 ? undefined : { placeIds: fresh.map((r) => r.id) },
    );
  },
  undo: (ctx, data: { placeIds: string[] }) => removeAdded(ctx, data.placeIds, "undo load"),
});

export const importPlacesTool = defineTool({
  name: "import_places",
  description:
    "Imports all restaurants within a radius of the team location from the map provider. " +
    "Run with dry_run first to preview; the real import needs confirmation.",
  input: z.object({
    radius: z.number().int().min(100).max(3000).default(700),
    dry_run: z.boolean().default(false),
  }),
  effect: "write",
  confirm: (input) => !input.dry_run,
  summarize: (input) => summaries.importPlaces(input.radius),
  handler: async (ctx, input) => {
    const team = getTeam(ctx);
    if (team.lat === null || team.lng === null) {
      throw new ToolError("invalid_input", E.noTeamLocation);
    }
    const fetched = await requireMap(ctx).nearbyRestaurants(team.lat, team.lng, input.radius);
    const known = new Set(
      ctx.db
        .select({ sourceId: places.sourceId })
        .from(places)
        .where(and(eq(places.teamId, team.id), eq(places.source, "kakao")))
        .all()
        .map((r) => r.sourceId),
    );
    const fresh = fetched.filter((p) => !known.has(p.sourceId));
    const preview = fresh
      .slice(0, 30)
      .map((p) => ({ name: p.name, genre: p.genre, category: p.category, distanceM: p.distanceM }));
    if (input.dry_run) {
      return ok({
        dryRun: true,
        fetched: fetched.length,
        toAdd: fresh.length,
        added: 0,
        skippedExisting: fetched.length - fresh.length,
        preview,
      });
    }
    const ids: string[] = [];
    ctx.db.transaction((tx) => {
      for (const p of fresh) {
        const id = newId("p");
        ids.push(id);
        tx.insert(places)
          .values({
            id,
            teamId: team.id,
            name: p.name,
            genre: p.genre,
            category: p.category,
            lat: p.lat,
            lng: p.lng,
            address: p.address,
            source: "kakao",
            sourceId: p.sourceId,
            sourceUrl: p.url,
            createdAt: ctx.now,
          })
          .run();
      }
    });
    return ok(
      {
        dryRun: false,
        fetched: fetched.length,
        toAdd: fresh.length,
        added: ids.length,
        skippedExisting: fetched.length - fresh.length,
        preview,
      },
      { placeIds: ids },
    );
  },
  undo: (ctx, data: { placeIds: string[] }) => removeAdded(ctx, data.placeIds, "undo import"),
});

export const getPlaceTool = defineTool({
  name: "get_place",
  description: "Shows one place: attributes, ratings, visit history and cooldown state.",
  input: z.object({ place_id: placeIdField }),
  effect: "read",
  handler: (ctx, { place_id }) => {
    const team = getTeam(ctx);
    const place = requirePlace(ctx, place_id, { includeRemoved: true });
    return ok({
      ...placeView(place, team),
      ...placeDetail(ctx.db, team, place, ctx.actor.memberId, ctx.now),
    });
  },
});

const PATCH_FIELDS = [
  "name",
  "genre",
  "price_min",
  "price_max",
  "distance_m",
  "address",
  "hours",
  "note",
] as const;
const COLUMN = {
  name: "name",
  genre: "genre",
  price_min: "priceMin",
  price_max: "priceMax",
  distance_m: "distanceM",
  address: "address",
  hours: "hours",
  note: "note",
} as const;

export const updatePlaceTool = defineTool({
  name: "update_place",
  description:
    "Edits place attributes entered by people (manual values). Use null to clear a value. " +
    "Price feedback such as 'it was expensive' belongs in submit_feedback, not here.",
  input: z.object({
    place_id: placeIdField,
    name: z.string().min(1).max(100).optional(),
    genre: genreField.optional(),
    price_min: price.nullable().optional(),
    price_max: price.nullable().optional(),
    distance_m: z.number().int().min(0).max(50_000).nullable().optional(),
    address: z.string().max(200).nullable().optional(),
    hours: z.string().max(100).nullable().optional(),
    note: z.string().max(500).nullable().optional(),
  }),
  effect: "write",
  handler: (ctx, input) => {
    const team = getTeam(ctx);
    const place = requirePlace(ctx, input.place_id);
    const set: Record<string, unknown> = {};
    const previous: Record<string, unknown> = {};
    const changed: string[] = [];
    for (const field of PATCH_FIELDS) {
      if (input[field] !== undefined) {
        const col = COLUMN[field];
        set[col] = input[field];
        previous[col] = place[col];
        changed.push(field);
      }
    }
    if (Object.keys(set).length === 0) throw new ToolError("invalid_input", E.nothingToChange);
    const row = ctx.db
      .update(places)
      .set({ ...set, updatedAt: ctx.now })
      .where(eq(places.id, place.id))
      .returning()
      .get();
    return ok({ place: placeView(row, team), changed }, { placeId: place.id, previous });
  },
  undo: (ctx, data: { placeId: string; previous: Record<string, unknown> }) => {
    ctx.db
      .update(places)
      .set({ ...data.previous, updatedAt: ctx.now })
      .where(eq(places.id, data.placeId))
      .run();
  },
});

/** Reads the place again, so undo keeps aliases changed since. */
function changeAliases(ctx: ToolContext, placeId: string, change: (now: string[]) => string[]) {
  const now = requirePlace(ctx, placeId, { includeRemoved: true }).aliases;
  return ctx.db
    .update(places)
    .set({ aliases: change(now), updatedAt: ctx.now })
    .where(eq(places.id, placeId))
    .returning()
    .get();
}

const without = (from: string[], drop: string[]) => {
  const keys = new Set(drop.map(nameKey));
  return from.filter((a) => !keys.has(nameKey(a)));
};

const aliasesInput = z.object({
  place_id: placeIdField,
  aliases: z.array(aliasField).min(1).max(MAX_ALIASES),
});

export const addPlaceAliasTool = defineTool({
  name: "add_place_alias",
  description:
    "Gives a place other names the team uses (nicknames, short names). Every search finds the place by them. " +
    "An alias can belong to one place only. To change the real name use update_place.",
  input: aliasesInput,
  effect: "write",
  handler: (ctx, input) => {
    const team = getTeam(ctx);
    const place = requirePlace(ctx, input.place_id);
    const added = uniqueAliases(input.aliases).filter((a) => !isCalled(place, a));
    if (added.length === 0) throw new ToolError("conflict", E.aliasAlready(place.name));
    if (place.aliases.length + added.length > MAX_ALIASES)
      throw new ToolError("invalid_input", E.tooManyAliases(MAX_ALIASES));
    requireFreeAliases(activePlaces(ctx.db, team.id), added, place.id);
    const row = changeAliases(ctx, place.id, (now) => [...now, ...added]);
    return ok({ place: placeView(row, team), added }, { placeId: place.id, added });
  },
  undo: (ctx, data: { placeId: string; added: string[] }) => {
    changeAliases(ctx, data.placeId, (now) => without(now, data.added));
  },
});

export const removePlaceAliasTool = defineTool({
  name: "remove_place_alias",
  description: "Removes aliases from a place. The place itself stays.",
  input: aliasesInput,
  effect: "write",
  handler: (ctx, input) => {
    const team = getTeam(ctx);
    const place = requirePlace(ctx, input.place_id);
    const left = without(place.aliases, input.aliases);
    const removed = place.aliases.filter((a) => !left.includes(a));
    if (removed.length === 0)
      throw new ToolError("not_found", E.aliasNotFound(place.name, input.aliases.join(", ")));
    const row = changeAliases(ctx, place.id, () => left);
    return ok({ place: placeView(row, team), removed }, { placeId: place.id, removed });
  },
  undo: (ctx, data: { placeId: string; removed: string[] }) => {
    changeAliases(ctx, data.placeId, (now) => [...without(now, data.removed), ...data.removed]);
  },
});

export const removePlaceTool = defineTool({
  name: "remove_place",
  description:
    "Removes a place from the pool indefinitely (closed, moved, wrong entry). History is kept and it can be restored. " +
    "For 'not for a while' use ban_place instead. Needs confirmation.",
  input: z.object({ place_id: placeIdField, reason: z.string().max(200).optional() }),
  effect: "destructive",
  summarize: (input, ctx) => {
    const place = requirePlace(ctx, input.place_id);
    return summaries.removePlace(place.name, input.reason);
  },
  handler: (ctx, input) => {
    const place = requirePlace(ctx, input.place_id);
    ctx.db
      .update(places)
      .set({ removedAt: ctx.now, removedReason: input.reason ?? null })
      .where(eq(places.id, place.id))
      .run();
    return ok({ removed: place.id, name: place.name }, { placeId: place.id });
  },
  undo: (ctx, data: { placeId: string }) => {
    ctx.db
      .update(places)
      .set({ removedAt: null, removedReason: null })
      .where(eq(places.id, data.placeId))
      .run();
  },
});

export const restorePlaceTool = defineTool({
  name: "restore_place",
  description: "Restores a place removed with remove_place.",
  input: z.object({ place_id: placeIdField }),
  effect: "write",
  handler: (ctx, { place_id }) => {
    const place = requirePlace(ctx, place_id, { includeRemoved: true });
    if (!place.removedAt) throw new ToolError("conflict", E.notRemoved(place.name));
    ctx.db
      .update(places)
      .set({ removedAt: null, removedReason: null })
      .where(and(eq(places.id, place.id)))
      .run();
    return ok(
      { restored: place.id, name: place.name },
      { placeId: place.id, removedAt: place.removedAt.getTime(), reason: place.removedReason },
    );
  },
  undo: (ctx, data: { placeId: string; removedAt: number; reason: string | null }) => {
    ctx.db
      .update(places)
      .set({ removedAt: new Date(data.removedAt), removedReason: data.reason })
      .where(and(eq(places.id, data.placeId), isNull(places.removedAt)))
      .run();
  },
});
