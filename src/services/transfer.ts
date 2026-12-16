import { copyFileSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname } from "node:path";
import Database from "better-sqlite3";
import { and, eq, inArray } from "drizzle-orm";
import { GENRE_IDS } from "../domain/genres";
import { errors as E } from "../messages/errors";
import type { DB } from "../store/db";
import {
  bans,
  dailySessions,
  feedback,
  memberVisits,
  type Place,
  places,
  visits,
} from "../store/schema";

/**
 * Moving data in and out (DESIGN.md 9.2): place lists as CSV/JSON, and whole-database backups.
 * These run on the server machine; loading places goes through `add_places` so it is logged.
 */

// ── place export / load ──────────────────────────────────────────────────────

export const PLACE_COLUMNS = [
  "name",
  "aliases",
  "genre",
  "address",
  "lat",
  "lng",
  "distance_m",
  "price_min",
  "price_max",
  "hours",
  "note",
  "source",
  "source_id",
  "source_url",
  "removed",
] as const;

export type PlaceRow = Record<(typeof PLACE_COLUMNS)[number], string | number | boolean | null>;

export function placeRows(db: DB, teamId: string, includeRemoved = false): PlaceRow[] {
  return db
    .select()
    .from(places)
    .where(eq(places.teamId, teamId))
    .all()
    .filter((p) => includeRemoved || p.removedAt === null)
    .sort((a, b) => a.name.localeCompare(b.name, "ko"))
    .map((p: Place) => ({
      name: p.name,
      aliases: p.aliases.join("|") || null,
      genre: p.genre,
      address: p.address,
      lat: p.lat,
      lng: p.lng,
      distance_m: p.distanceM,
      price_min: p.priceMin,
      price_max: p.priceMax,
      hours: p.hours,
      note: p.note,
      source: p.source,
      source_id: p.sourceId,
      source_url: p.sourceUrl,
      removed: p.removedAt !== null,
    }));
}

const csvCell = (v: unknown): string => {
  if (v === null || v === undefined) return "";
  const s = String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function toCsv(rows: PlaceRow[]): string {
  const lines = [PLACE_COLUMNS.join(",")];
  for (const r of rows) lines.push(PLACE_COLUMNS.map((c) => csvCell(r[c])).join(","));
  // BOM so Excel reads Korean correctly
  return `﻿${lines.join("\r\n")}\r\n`;
}

/** RFC 4180 CSV → records keyed by the header row. */
export function parseCsv(text: string): Record<string, string>[] {
  const src = text.replace(/^﻿/, "");
  const records: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      row.push(cell);
      records.push(row);
      row = [];
      cell = "";
    } else cell += ch;
  }
  if (cell || row.length) {
    row.push(cell);
    records.push(row);
  }
  const nonEmpty = records.filter((r) => r.some((c) => c.trim()));
  const [header, ...body] = nonEmpty;
  if (!header) return [];
  const keys = header.map((h) => h.trim().toLowerCase());
  return body.map((r) => Object.fromEntries(keys.map((k, i) => [k, r[i] ?? ""])));
}

/** A JSON array, `{ places: [...] }` (list_places output) or CSV. */
export function parsePlaceFile(text: string): Record<string, unknown>[] {
  const trimmed = text.replace(/^﻿/, "").trim();
  if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
    const data = JSON.parse(trimmed) as unknown;
    const list = Array.isArray(data) ? data : (data as { places?: unknown }).places;
    if (!Array.isArray(list)) throw new Error(E.jsonNotArray);
    return list as Record<string, unknown>[];
  }
  return parseCsv(trimmed);
}

const str = (v: unknown) => (v === null || v === undefined || v === "" ? undefined : String(v));
const num = (v: unknown) => {
  const s = str(v);
  if (s === undefined) return undefined;
  const n = Number(s.replace(/,/g, ""));
  return Number.isFinite(n) ? n : undefined;
};
const int = (v: unknown) => {
  const n = num(v);
  return n === undefined ? undefined : Math.round(n);
};

export interface LoadItem {
  line: number;
  name: string;
  input?: Record<string, unknown>;
  error?: string;
  removed: boolean;
}

/** Turns file records into add_places inputs, checking what can be checked before calling it. */
export function loadItems(records: Record<string, unknown>[]): LoadItem[] {
  return records.map((r, i) => {
    // accept both export columns and list_places/placeView keys
    const name = str(r.name)?.trim() ?? "";
    const genre = str(r.genre)?.trim().toLowerCase();
    const item: LoadItem = {
      line: i + 1,
      name,
      removed: ["true", "1", "yes"].includes(String(r.removed ?? "").toLowerCase()),
    };
    if (!name) return { ...item, error: E.noName };
    if (!genre || !(GENRE_IDS as string[]).includes(genre))
      return { ...item, error: E.badGenre(genre) };
    const lat = num(r.lat);
    const lng = num(r.lng);
    // "a|b" in exports, an array in list_places output
    const aliases = (
      Array.isArray(r.aliases) ? r.aliases.map(String) : (str(r.aliases) ?? "").split("|")
    )
      .map((a) => a.trim())
      .filter(Boolean);
    const input: Record<string, unknown> = {
      name,
      aliases: aliases.length ? aliases : undefined,
      genre,
      address: str(r.address),
      distance_m: int(r.distance_m ?? r.distanceM),
      price_min: int(r.price_min ?? r.priceMin),
      price_max: int(r.price_max ?? r.priceMax),
      hours: str(r.hours),
      note: str(r.note),
    };
    const sourceId = str(r.source_id);
    if (str(r.source) === "kakao" && sourceId && lat !== undefined && lng !== undefined) {
      input.map = {
        source_id: sourceId,
        name,
        category: "",
        genre,
        lat,
        lng,
        address: str(r.address) ?? null,
        url: str(r.source_url) ?? null,
      };
    } else {
      input.lat = lat;
      input.lng = lng;
    }
    for (const k of Object.keys(input)) if (input[k] === undefined) delete input[k];
    return { ...item, input };
  });
}

// ── purge ────────────────────────────────────────────────────────────────────

export interface PurgeCounts {
  visits: number;
  feedback: number;
  bans: number;
  memberVisits: number;
}

export function purgeCounts(db: DB, placeId: string): PurgeCounts {
  const count = (rows: unknown[]) => rows.length;
  return {
    visits: count(
      db.select({ id: visits.id }).from(visits).where(eq(visits.placeId, placeId)).all(),
    ),
    feedback: count(
      db.select({ id: feedback.id }).from(feedback).where(eq(feedback.placeId, placeId)).all(),
    ),
    bans: count(db.select({ id: bans.id }).from(bans).where(eq(bans.placeId, placeId)).all()),
    memberVisits: count(
      db
        .select({ id: memberVisits.id })
        .from(memberVisits)
        .where(eq(memberVisits.placeId, placeId))
        .all(),
    ),
  };
}

/**
 * Deletes a place and everything recorded about it, for good. Sessions keep their day but lose the
 * confirmation and the candidate entry. Not undoable: the CLI asks first and suggests a backup.
 */
export function purgePlace(db: DB, teamId: string, placeId: string): void {
  db.transaction((tx) => {
    tx.delete(feedback).where(eq(feedback.placeId, placeId)).run();
    tx.delete(visits).where(eq(visits.placeId, placeId)).run();
    tx.delete(memberVisits).where(eq(memberVisits.placeId, placeId)).run();
    tx.delete(bans).where(eq(bans.placeId, placeId)).run();
    const sessions = tx
      .select()
      .from(dailySessions)
      .where(eq(dailySessions.teamId, teamId))
      .all()
      .filter(
        (s) =>
          s.confirmedPlaceId === placeId ||
          s.candidates.some((c) => c.placeId === placeId) ||
          s.shownPlaceIds.includes(placeId),
      );
    for (const s of sessions)
      tx.update(dailySessions)
        .set({
          confirmedPlaceId: s.confirmedPlaceId === placeId ? null : s.confirmedPlaceId,
          confirmedBy: s.confirmedPlaceId === placeId ? null : s.confirmedBy,
          candidates: s.candidates.filter((c) => c.placeId !== placeId),
          shownPlaceIds: s.shownPlaceIds.filter((id) => id !== placeId),
        })
        .where(inArray(dailySessions.id, [s.id]))
        .run();
    tx.delete(places)
      .where(and(eq(places.id, placeId), eq(places.teamId, teamId)))
      .run();
  });
}

// ── backup / restore ─────────────────────────────────────────────────────────

/** `$JMC_HOME/backups/jmc-20261213-214500.db` */
export function defaultBackupPath(home: string, now = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  const stamp = `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`;
  return `${home}/backups/jmc-${stamp}.db`;
}

/** A consistent copy of a live database (SQLite online backup; safe while the server runs). */
export async function backupDb(dbPath: string, target: string): Promise<void> {
  if (!existsSync(dbPath)) throw new Error(E.dbMissing(dbPath));
  if (existsSync(target)) throw new Error(E.fileExists(target));
  mkdirSync(dirname(target), { recursive: true });
  const src = new Database(dbPath, { readonly: true, fileMustExist: true });
  try {
    await src.backup(target);
  } finally {
    src.close();
  }
}

/** Checks that a file is a JMC database; returns its teams and place count. */
export function inspectBackup(file: string): { teams: string[]; places: number } {
  if (!existsSync(file)) throw new Error(E.fileMissing(file));
  let db: Database.Database;
  try {
    db = new Database(file, { readonly: true, fileMustExist: true });
  } catch {
    throw new Error(E.notSqlite(file));
  }
  try {
    const tables = new Set(
      (
        db.prepare("select name from sqlite_master where type='table'").all() as { name: string }[]
      ).map((t) => t.name),
    );
    if (!tables.has("teams") || !tables.has("places") || !tables.has("members"))
      throw new Error(E.notBackup(file));
    const teams = (db.prepare("select name from teams").all() as { name: string }[]).map(
      (t) => t.name,
    );
    const count = (db.prepare("select count(*) as n from places").get() as { n: number }).n;
    return { teams, places: count };
  } catch (e) {
    if ((e as Error).message === E.notBackup(file)) throw e;
    throw new Error(E.notBackup(file));
  } finally {
    db.close();
  }
}

/** Replaces the database file with a backup (the server must be stopped). */
export function restoreDb(file: string, dbPath: string): void {
  inspectBackup(file);
  mkdirSync(dirname(dbPath), { recursive: true });
  for (const ext of ["-wal", "-shm"]) rmSync(`${dbPath}${ext}`, { force: true });
  copyFileSync(file, dbPath);
}
