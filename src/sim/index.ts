import {
  type AlgoParams,
  addDays,
  type CoreMemberVisit,
  type CorePlace,
  type CoreRating,
  type CoreVisit,
  type DateStr,
  DEFAULT_PARAMS,
  dayDiff,
  mulberry32,
  planExploration,
  type Rng,
  recommend,
  weightedIndex,
} from "../core";
import { cli } from "../messages/cli";
import { errors as E } from "../messages/errors";

const M = cli.simulate.metrics;
const R = cli.simulate.report;

/**
 * Simulator for tuning algorithm parameters (DESIGN.md 4.10). Virtual members with hidden tastes
 * get the real recommender's list every workday, the team picks one, some members are away or eat
 * elsewhere, and some rate the place. Pure: no database, deterministic for a seed.
 */

export interface SimOptions {
  days: number;
  users: number;
  seed: number;
  params: AlgoParams;
  /** Places to use; generated when omitted. */
  places?: CorePlace[];
  placeCount?: number;
  /** Candidates per day (the team setting `recommendCount`). */
  count?: number;
  /** Chance a member is away on a given day. */
  absence?: number;
  /** Chance a present member rates the lunch. */
  ratingRate?: number;
  start?: DateStr;
}

export interface SimDay {
  date: DateStr;
  candidates: string[];
  chosen: string;
  genre: string;
  explore: boolean;
  participants: number;
  /** Mean hidden utility of the participants for the chosen place (higher is better). */
  satisfaction: number;
}

export interface SimMetrics {
  days: number;
  /** Days between two visits to the same place. */
  revisitMedian: number | null;
  revisitP10: number | null;
  revisitMin: number | null;
  /** Longest run of the same genre on consecutive lunches. */
  maxGenreStreak: number;
  /** Share of lunches whose genre equals the previous lunch's. */
  sameGenreRate: number;
  /** Share of the pool recommended at least once. */
  coverage: number;
  /** Share of lunches at the 5 most visited places. */
  top5Share: number;
  distinctVisited: number;
  /** Mean satisfaction of the chosen place, and of the best place that day (for reference). */
  satisfaction: number;
  bestPossible: number;
  /** Share of days with an exploration slot. */
  exploreRate: number;
}

export interface SimResult {
  metrics: SimMetrics;
  timeline: SimDay[];
  places: CorePlace[];
}

const GENRE_MIX: [string, number][] = [
  ["korean", 6],
  ["chinese", 3],
  ["japanese", 3],
  ["western", 2],
  ["asian", 2],
  ["snack", 2],
  ["fastfood", 1],
  ["meat", 2],
  ["seafood", 1],
  ["chicken", 1],
];

function normal(rng: Rng): number {
  // Box-Muller
  const u = Math.max(rng(), 1e-9);
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rng());
}

export function generatePlaces(n: number, rng: Rng): CorePlace[] {
  const weights = GENRE_MIX.map(([, w]) => w);
  return Array.from({ length: n }, (_, i) => {
    const genre = GENRE_MIX[weightedIndex(weights, rng)]![0];
    return {
      id: `p${String(i + 1).padStart(2, "0")}`,
      name: `${genre}-${i + 1}`,
      genre,
      distanceM: Math.round(80 + rng() * 820),
      price: Math.round((7 + rng() * 9) * 1000),
      aspectSignal: 0,
    };
  });
}

interface SimMember {
  id: string;
  budget: number | null;
  /** Hidden utility per place. */
  taste: Map<string, number>;
}

function makeMembers(n: number, places: CorePlace[], rng: Rng): SimMember[] {
  // a shared quality per place plus personal genre and place preferences
  const quality = new Map(places.map((p) => [p.id, normal(rng) * 0.6]));
  return Array.from({ length: n }, (_, i) => {
    const genre = new Map<string, number>();
    const taste = new Map<string, number>();
    for (const p of places) {
      if (!genre.has(p.genre)) genre.set(p.genre, normal(rng) * 0.5);
      const far = (p.distanceM ?? 300) / 600;
      taste.set(p.id, quality.get(p.id)! + genre.get(p.genre)! + normal(rng) * 0.4 - far * 0.5);
    }
    return { id: `u${i + 1}`, budget: rng() < 0.3 ? 10_000 : null, taste };
  });
}

const isWeekend = (d: DateStr) => {
  const day = new Date(`${d}T00:00:00Z`).getUTCDay();
  return day === 0 || day === 6;
};

/** Utility of eating the same place again soon: people tire of repeats. */
function tired(history: CoreMemberVisit[], memberId: string, placeId: string, today: DateStr) {
  let penalty = 0;
  for (const v of history)
    if (v.memberId === memberId && v.placeId === placeId)
      penalty += Math.exp(-dayDiff(v.date, today) / 7);
  return penalty * 0.8;
}

export function simulate(o: SimOptions): SimResult {
  const rng = mulberry32(o.seed);
  const places = o.places ?? generatePlaces(o.placeCount ?? 25, rng);
  const members = makeMembers(o.users, places, rng);
  const count = o.count ?? 3;
  const absence = o.absence ?? 0.1;
  const ratingRate = o.ratingRate ?? 0.6;

  const visits: CoreVisit[] = [];
  const memberVisits: CoreMemberVisit[] = [];
  const ratings: CoreRating[] = [];
  const timeline: SimDay[] = [];
  const recommended = new Set<string>();
  let credit = 0;
  let bestSum = 0;
  let date = o.start ?? "2026-01-05";

  while (timeline.length < o.days) {
    if (isWeekend(date)) {
      date = addDays(date, 1);
      continue;
    }
    const present = members.filter(() => rng() >= absence);
    const who = present.length ? present : [members[0]!];
    const plan = planExploration(credit, o.params.exploreEpsilon);
    const rec = recommend({
      today: date,
      places,
      visits,
      ratings,
      members: who.map((m) => ({ id: m.id, name: m.id, budget: m.budget, maxDistance: null })),
      memberVisits,
      bans: [],
      params: o.params,
      count,
      exploreSlots: plan.slots,
      seed: Math.floor(rng() * 2 ** 31),
    });
    credit = plan.credit - rec.exploreUsed;
    if (rec.picks.length === 0) break;
    for (const p of rec.picks) recommended.add(p.place.id);

    const utility = (placeId: string) =>
      who.reduce(
        (s, m) => s + m.taste.get(placeId)! - tired(memberVisits, m.id, placeId, date),
        0,
      ) / who.length;
    // the team leans to the candidate it likes most, not always
    const scores = rec.picks.map((p) => utility(p.place.id));
    const max = Math.max(...scores);
    const chosenIndex = weightedIndex(
      scores.map((s) => Math.exp((s - max) / 0.3)),
      rng,
    );
    const chosen = rec.picks[chosenIndex]!;
    const satisfaction = scores[chosenIndex]!;
    bestSum += Math.max(...places.map((p) => utility(p.id)));

    visits.push({ placeId: chosen.place.id, genre: chosen.place.genre, date });
    for (const m of who) {
      memberVisits.push({
        memberId: m.id,
        placeId: chosen.place.id,
        genre: chosen.place.genre,
        date,
      });
      if (rng() < ratingRate) {
        const u = m.taste.get(chosen.place.id)! + normal(rng) * 0.3;
        ratings.push({
          memberId: m.id,
          placeId: chosen.place.id,
          rating: Math.max(1, Math.min(5, Math.round(3 + u * 1.5))),
        });
      }
    }
    // some of those away eat somewhere in the pool on their own
    for (const m of members)
      if (!who.includes(m) && rng() < 0.5) {
        const p = places[Math.floor(rng() * places.length)]!;
        memberVisits.push({ memberId: m.id, placeId: p.id, genre: p.genre, date });
      }

    timeline.push({
      date,
      candidates: rec.picks.map((p) => p.place.id),
      chosen: chosen.place.id,
      genre: chosen.place.genre,
      explore: rec.exploreUsed > 0,
      participants: who.length,
      satisfaction,
    });
    date = addDays(date, 1);
  }

  return { metrics: metricsOf(timeline, places.length, recommended, bestSum), timeline, places };
}

function quantile(sorted: number[], q: number): number | null {
  if (sorted.length === 0) return null;
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]!;
}

export function metricsOf(
  timeline: SimDay[],
  poolSize: number,
  recommended: Set<string>,
  bestSum: number,
): SimMetrics {
  const last = new Map<string, number>();
  const gaps: number[] = [];
  const visitsPer = new Map<string, number>();
  let streak = 0;
  let maxStreak = 0;
  let same = 0;
  timeline.forEach((d, i) => {
    const prev = last.get(d.chosen);
    if (prev !== undefined) gaps.push(i - prev);
    last.set(d.chosen, i);
    visitsPer.set(d.chosen, (visitsPer.get(d.chosen) ?? 0) + 1);
    if (i > 0 && timeline[i - 1]!.genre === d.genre) {
      streak++;
      same++;
    } else streak = 1;
    maxStreak = Math.max(maxStreak, streak);
  });
  gaps.sort((a, b) => a - b);
  const top5 = [...visitsPer.values()]
    .sort((a, b) => b - a)
    .slice(0, 5)
    .reduce((a, b) => a + b, 0);
  const n = timeline.length || 1;
  return {
    days: timeline.length,
    revisitMedian: quantile(gaps, 0.5),
    revisitP10: quantile(gaps, 0.1),
    revisitMin: gaps[0] ?? null,
    maxGenreStreak: maxStreak,
    sameGenreRate: timeline.length > 1 ? same / (timeline.length - 1) : 0,
    coverage: recommended.size / poolSize,
    top5Share: top5 / n,
    distinctVisited: visitsPer.size,
    satisfaction: timeline.reduce((s, d) => s + d.satisfaction, 0) / n,
    bestPossible: bestSum / n,
    exploreRate: timeline.filter((d) => d.explore).length / n,
  };
}

/** Averages metrics over several seeds (nulls skipped). */
export function averageMetrics(list: SimMetrics[]): SimMetrics {
  const keys = Object.keys(list[0]!) as (keyof SimMetrics)[];
  const out = {} as Record<keyof SimMetrics, number | null>;
  for (const k of keys) {
    const vals = list.map((m) => m[k]).filter((v): v is number => v !== null);
    out[k] = vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
  }
  return out as unknown as SimMetrics;
}

/** `key: value` lines (YAML-ish) or JSON → parameter overrides, checked against AlgoParams. */
export function parseParams(text: string): Partial<AlgoParams> {
  const trimmed = text.trim();
  const raw: Record<string, unknown> = trimmed.startsWith("{")
    ? JSON.parse(trimmed)
    : Object.fromEntries(
        trimmed
          .split(/\r?\n/)
          .map((l) => l.replace(/#.*$/, "").trim())
          .filter(Boolean)
          .map((l) => {
            const m = /^([A-Za-z]\w*)\s*[:=]\s*(.+)$/.exec(l);
            if (!m) throw new Error(E.paramsBadLine(l));
            return [m[1]!, m[2]!.trim()];
          }),
      );
  const out: Partial<AlgoParams> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (!(k in DEFAULT_PARAMS))
      throw new Error(E.paramsUnknown(k, Object.keys(DEFAULT_PARAMS).join(", ")));
    const n = Number(v);
    if (!Number.isFinite(n)) throw new Error(E.paramsNotNumber(k, String(v)));
    (out as Record<string, number>)[k] = n;
  }
  return out;
}

const esc = (s: string) =>
  s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

export const METRIC_LABELS: [keyof SimMetrics, string, (v: number) => string][] = [
  ["revisitMedian", M.revisitMedian, (v) => v.toFixed(1)],
  ["revisitP10", M.revisitP10, (v) => v.toFixed(1)],
  ["revisitMin", M.revisitMin, (v) => v.toFixed(1)],
  ["maxGenreStreak", M.maxGenreStreak, (v) => v.toFixed(1)],
  ["sameGenreRate", M.sameGenreRate, (v) => `${(v * 100).toFixed(0)}%`],
  ["coverage", M.coverage, (v) => `${(v * 100).toFixed(0)}%`],
  ["top5Share", M.top5Share, (v) => `${(v * 100).toFixed(0)}%`],
  ["distinctVisited", M.distinctVisited, (v) => v.toFixed(1)],
  ["exploreRate", M.exploreRate, (v) => `${(v * 100).toFixed(0)}%`],
  ["satisfaction", M.satisfaction, (v) => v.toFixed(2)],
  ["bestPossible", M.bestPossible, (v) => v.toFixed(2)],
];

export function formatMetric(k: keyof SimMetrics, v: number | null): string {
  if (v === null) return "-";
  return METRIC_LABELS.find(([key]) => key === k)![2](v);
}

/** A self-contained HTML report: metrics per variant and the first run's timeline. */
export function htmlReport(o: {
  title: string;
  variants: { label: string; metrics: SimMetrics }[];
  sample: SimResult;
}): string {
  const head = `<tr><th>${esc(R.metric)}</th>${o.variants.map((v) => `<th>${esc(v.label)}</th>`).join("")}</tr>`;
  const rows = METRIC_LABELS.map(
    ([k, label]) =>
      `<tr><td>${esc(label)}</td>${o.variants.map((v) => `<td>${formatMetric(k, v.metrics[k])}</td>`).join("")}</tr>`,
  ).join("");
  const names = new Map(o.sample.places.map((p) => [p.id, p]));
  const timeline = o.sample.timeline
    .map(
      (d) =>
        `<tr><td>${d.date}</td><td>${esc(names.get(d.chosen)?.name ?? d.chosen)}</td><td>${esc(d.genre)}</td><td>${d.explore ? esc(R.explore) : ""}</td><td>${d.participants}</td><td>${d.satisfaction.toFixed(2)}</td></tr>`,
    )
    .join("");
  return `<!DOCTYPE html><html lang="ko"><head><meta charset="utf-8"><title>${esc(o.title)}</title>
<style>body{font-family:system-ui,"Malgun Gothic",sans-serif;margin:24px;color:#222}table{border-collapse:collapse;margin:12px 0}td,th{border:1px solid #ddd;padding:4px 10px;text-align:right}td:first-child,th:first-child{text-align:left}th{background:#f4f4f0}</style>
</head><body><h1>${esc(o.title)}</h1><h2>${esc(R.metric)}</h2><table>${head}${rows}</table>
<h2>${esc(R.timeline(o.variants[0]!.label))}</h2><table><tr>${R.columns.map((c) => `<th>${esc(c)}</th>`).join("")}</tr>${timeline}</table></body></html>`;
}
