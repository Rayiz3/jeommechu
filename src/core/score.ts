import { dayDiff } from "./dates";
import type {
  CoreMember,
  CorePlace,
  CoreRating,
  ExcludedPlace,
  ExcludeReason,
  Factors,
  ScoredPlace,
  ScoreInput,
  ScoreResult,
} from "./types";

function mean(values: readonly number[]): number {
  if (values.length === 0) return 0;
  let s = 0;
  for (const v of values) s += v;
  return s / values.length;
}

function stdDev(values: readonly number[]): number {
  if (values.length < 2) return 0;
  const m = mean(values);
  return Math.sqrt(mean(values.map((v) => (v - m) ** 2)));
}

function groupBy<T>(items: readonly T[], key: (item: T) => string): Map<string, T[]> {
  const map = new Map<string, T[]>();
  for (const item of items) {
    const k = key(item);
    const list = map.get(k);
    if (list) list.push(item);
    else map.set(k, [item]);
  }
  return map;
}

/** Bayesian average: (sum + m * prior) / (n + m). */
function bayes(ratings: readonly number[], prior: number, m: number): number {
  let sum = 0;
  for (const r of ratings) sum += r;
  return (sum + m * prior) / (ratings.length + m);
}

/** Maps a 1..5 rating to roughly -1..1. */
function ratingFeature(rating: number): number {
  return (rating - 3) / 2;
}

/**
 * Applies hard filters, then computes the score, cooldown multipliers and the
 * softmax probability of every remaining place (DESIGN.md 4.2 to 4.5, 4.8).
 */
export function scorePlaces(input: ScoreInput): ScoreResult {
  const { today, params: p, members } = input;
  const c = input.constraints ?? {};

  const allRatings = input.ratings.map((r) => r.rating);
  const globalMean = allRatings.length > 0 ? mean(allRatings) : 3;
  const ratingsByPlace = groupBy(input.ratings, (r) => r.placeId);
  const pastVisits = input.visits.filter((v) => dayDiff(v.date, today) >= 0);
  const visitsByPlace = groupBy(pastVisits, (v) => v.placeId);

  const genreLoad = new Map<string, number>();
  for (const v of pastVisits) {
    const dt = dayDiff(v.date, today);
    genreLoad.set(v.genre, (genreLoad.get(v.genre) ?? 0) + Math.exp(-dt / p.genreTauDays));
  }

  // per-member history (DESIGN.md 4.8): last visit per place and genre load, per participant
  const personal = members.length > 0 && input.memberVisits !== undefined;
  const memberLast = new Map<string, Map<string, number>>();
  const memberGenre = new Map<string, Map<string, number>>();
  if (personal) {
    for (const m of members) {
      memberLast.set(m.id, new Map());
      memberGenre.set(m.id, new Map());
    }
    for (const v of input.memberVisits!) {
      const last = memberLast.get(v.memberId);
      const genre = memberGenre.get(v.memberId);
      if (!last || !genre) continue;
      const dt = dayDiff(v.date, today);
      if (dt < 0) continue;
      const prev = last.get(v.placeId);
      if (prev === undefined || dt < prev) last.set(v.placeId, dt);
      genre.set(v.genre, (genre.get(v.genre) ?? 0) + Math.exp(-dt / p.genreTauDays));
    }
  }
  const placeCooldown = (dt: number | null | undefined) =>
    dt === null || dt === undefined
      ? 1
      : 1 - (1 - p.cooldownFloor) * Math.exp(-dt / p.cooldownTauDays);
  const genreCooldownOf = (load: number) => 1 / (1 + p.genreAlpha * load);
  /** Geometric mean, i.e. the mean in log space where the softmax works. */
  const geoMean = (xs: number[]) => Math.exp(mean(xs.map((x) => Math.log(x))));

  const memberIds = new Set(members.map((m) => m.id));
  const banned = new Set(
    input.bans
      .filter(
        (b) => dayDiff(today, b.until) > 0 && (b.memberId === null || memberIds.has(b.memberId)),
      )
      .map((b) => b.placeId),
  );
  const excludeIds = new Set(c.excludePlaceIds ?? []);
  const excludeGenres = new Set(c.excludeGenres ?? []);
  const includeGenres = c.includeGenres?.length ? new Set(c.includeGenres) : null;

  const eligible: Omit<ScoredPlace, "probability">[] = [];
  const excluded: ExcludedPlace[] = [];

  for (const place of input.places) {
    const placeRatings = ratingsByPlace.get(place.id) ?? [];
    const reason = hardFilter(place, members, placeRatings);
    if (reason) {
      excluded.push({ place, reason });
      continue;
    }

    const teamRating = bayes(
      placeRatings.map((r) => r.rating),
      globalMean,
      p.ratingPriorWeight,
    );
    const visits = visitsByPlace.get(place.id) ?? [];
    let decayedVisits = 0;
    let lastDt: number | null = null;
    for (const v of visits) {
      const dt = dayDiff(v.date, today);
      decayedVisits += 0.5 ** (dt / p.freqHalfLifeDays);
      if (lastDt === null || dt < lastDt) lastDt = dt;
    }

    const dist = place.distanceM === null ? 0 : -place.distanceM / p.d0;
    const freq = Math.log(1 + decayedVisits);
    const aspect = Math.tanh(place.aspectSignal / 3);
    const shared = p.betaDist * dist + p.betaFreq * freq + p.betaAspect * aspect;

    let price = 0;
    let rating: number;
    let score: number;
    if (members.length === 0) {
      rating = ratingFeature(teamRating);
      score = shared + p.betaRating * rating;
    } else {
      const memberScores: number[] = [];
      const priceFeatures: number[] = [];
      const ratingFeatures: number[] = [];
      for (const m of members) {
        const own = placeRatings.filter((r) => r.memberId === m.id).map((r) => r.rating);
        const personal = bayes(own, teamRating, p.ratingPriorWeight);
        const fr = ratingFeature(personal);
        const fp =
          m.budget && place.price !== null ? -Math.max(0, place.price - m.budget) / m.budget : 0;
        ratingFeatures.push(fr);
        priceFeatures.push(fp);
        memberScores.push(shared + p.betaPrice * fp + p.betaRating * fr);
      }
      price = mean(priceFeatures);
      rating = mean(ratingFeatures);
      score = mean(memberScores) - p.disagreementLambda * stdDev(memberScores);
    }

    let cooldown: number;
    let genreCooldown: number;
    const newFor: string[] = [];
    if (personal) {
      const own = members.map((m) => memberLast.get(m.id)!.get(place.id));
      cooldown = geoMean(own.map(placeCooldown));
      genreCooldown = geoMean(
        members.map((m) => genreCooldownOf(memberGenre.get(m.id)!.get(place.genre) ?? 0)),
      );
      members.forEach((m, i) => {
        if (own[i] === undefined) newFor.push(m.name ?? m.id);
      });
    } else {
      cooldown = placeCooldown(lastDt);
      genreCooldown = genreCooldownOf(genreLoad.get(place.genre) ?? 0);
    }
    const logit = score / p.temperature + Math.log(cooldown) + Math.log(genreCooldown);

    const factors: Factors = {
      dist,
      price,
      rating,
      freq,
      aspect,
      score,
      cooldown,
      genreCooldown,
      logit,
      teamRating,
      ratingCount: placeRatings.length,
      visitCount: visits.length,
      daysSinceVisit: lastDt,
      newFor,
    };
    eligible.push({ place, factors, explore: visits.length < p.exploreMinVisits });
  }

  const maxLogit = Math.max(...eligible.map((e) => e.factors.logit));
  const weights = eligible.map((e) => Math.exp(e.factors.logit - maxLogit));
  const total = weights.reduce((a, b) => a + b, 0);

  return {
    eligible: eligible.map((e, i) => ({ ...e, probability: total > 0 ? weights[i]! / total : 0 })),
    excluded,
  };

  function hardFilter(
    place: CorePlace,
    participants: readonly CoreMember[],
    placeRatings: readonly CoreRating[],
  ): ExcludeReason | null {
    if (banned.has(place.id)) return "banned";
    if (excludeIds.has(place.id)) return "excluded";
    if (excludeGenres.has(place.genre)) return "genre_excluded";
    if (includeGenres && !includeGenres.has(place.genre)) return "genre_not_included";
    if (place.distanceM !== null) {
      if (c.maxDistance !== undefined && place.distanceM > c.maxDistance) return "too_far";
      if (participants.some((m) => m.maxDistance !== null && place.distanceM! > m.maxDistance)) {
        return "too_far";
      }
    }
    if (c.maxPrice !== undefined && place.price !== null && place.price > c.maxPrice) {
      return "over_budget";
    }
    for (const m of participants) {
      const own = placeRatings.filter((r) => r.memberId === m.id).map((r) => r.rating);
      if (own.length > 0 && mean(own) <= p.miseryThreshold) return "vetoed";
    }
    return null;
  }
}
