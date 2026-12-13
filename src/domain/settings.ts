import { z } from "zod";
import { DEFAULT_PARAMS } from "../core/params";

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "HH:MM");
export const WEEKDAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;

const n = (v: number) => z.number().positive().default(v);
const p01 = (v: number) => z.number().min(0).max(1).default(v);

export const algoParamsSchema = z.object({
  d0: n(DEFAULT_PARAMS.d0),
  betaDist: z.number().min(0).default(DEFAULT_PARAMS.betaDist),
  betaPrice: z.number().min(0).default(DEFAULT_PARAMS.betaPrice),
  betaRating: z.number().min(0).default(DEFAULT_PARAMS.betaRating),
  betaFreq: z.number().min(0).default(DEFAULT_PARAMS.betaFreq),
  betaAspect: z.number().min(0).default(DEFAULT_PARAMS.betaAspect),
  freqHalfLifeDays: n(DEFAULT_PARAMS.freqHalfLifeDays),
  ratingPriorWeight: n(DEFAULT_PARAMS.ratingPriorWeight),
  cooldownFloor: z.number().min(0.001).max(1).default(DEFAULT_PARAMS.cooldownFloor),
  cooldownTauDays: n(DEFAULT_PARAMS.cooldownTauDays),
  genreTauDays: n(DEFAULT_PARAMS.genreTauDays),
  genreAlpha: z.number().min(0).default(DEFAULT_PARAMS.genreAlpha),
  temperature: z.number().min(0.05).max(10).default(DEFAULT_PARAMS.temperature),
  exploreEpsilon: p01(DEFAULT_PARAMS.exploreEpsilon),
  exploreMinVisits: z.number().int().min(0).default(DEFAULT_PARAMS.exploreMinVisits),
  diversityPenalty: p01(DEFAULT_PARAMS.diversityPenalty),
  miseryThreshold: z.number().min(0).max(5).default(DEFAULT_PARAMS.miseryThreshold),
  disagreementLambda: z.number().min(0).default(DEFAULT_PARAMS.disagreementLambda),
});

export const teamSettingsSchema = z.object({
  lunchTime: time.default("12:00"),
  feedbackTime: time.default("13:30"),
  workdays: z.array(z.enum(WEEKDAYS)).default(["mon", "tue", "wed", "thu", "fri"]),
  skipHolidays: z.boolean().default(true),
  recommendCount: z.number().int().min(1).max(5).default(3),
  maxDistance: z.number().positive().nullable().default(null),
  algo: algoParamsSchema.default(DEFAULT_PARAMS),
});
export type TeamSettings = z.infer<typeof teamSettingsSchema>;

export const memberSettingsSchema = z.object({
  /** Personal adventure level; the team temperature is the mean of participants who set one. */
  temperature: z.number().min(0.05).max(10).nullable().default(null),
  maxDistance: z.number().positive().nullable().default(null),
  budget: z.number().positive().nullable().default(null),
  feedbackDm: z.boolean().default(true),
});
export type MemberSettings = z.infer<typeof memberSettingsSchema>;

export function resolveTeamSettings(raw: unknown): TeamSettings {
  return teamSettingsSchema.parse(raw ?? {});
}

export function resolveMemberSettings(raw: unknown): MemberSettings {
  return memberSettingsSchema.parse(raw ?? {});
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Deep-merges a patch into stored raw settings. `null` values are kept (they reset nullable fields). */
export function mergeSettings(
  raw: Record<string, unknown>,
  patch: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...raw };
  for (const [k, v] of Object.entries(patch)) {
    out[k] = isPlainObject(v) && isPlainObject(out[k]) ? mergeSettings(out[k], v) : v;
  }
  return out;
}

/** Converts `lunch_time` / `algo.temperature` style keys to a nested camelCase patch. */
export function keyValueToPatch(key: string, value: unknown): Record<string, unknown> {
  const parts = key
    .split(".")
    .map((p) => p.replace(/[_-]([a-z])/g, (_, c: string) => c.toUpperCase()));
  let patch: Record<string, unknown> = { [parts.at(-1)!]: value };
  for (let i = parts.length - 2; i >= 0; i--) patch = { [parts[i]!]: patch };
  return patch;
}

/** Parses CLI text values: JSON when possible, weekday ranges like "mon-fri", otherwise the string. */
export function parseSettingValue(key: string, text: string): unknown {
  if (/workdays$/.test(key)) {
    const range = /^(\w{3})-(\w{3})$/.exec(text);
    if (range) {
      const a = WEEKDAYS.indexOf(range[1] as (typeof WEEKDAYS)[number]);
      const b = WEEKDAYS.indexOf(range[2] as (typeof WEEKDAYS)[number]);
      if (a >= 0 && b >= a) return WEEKDAYS.slice(a, b + 1);
    }
    return text.split(",").map((s) => s.trim());
  }
  if (text === "off") return false;
  if (text === "on") return true;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}
