import { mulberry32, weightedIndex } from "./rng";
import { scorePlaces } from "./score";
import type { Pick, ReasonCode, RecommendInput, RecommendResult, ScoredPlace } from "./types";

/**
 * Samples `count` places without replacement (DESIGN.md 4.6, 4.7).
 * Exploration slots are filled first from the exploration pool; each pick
 * lowers the weight of the remaining places of the same genre.
 */
export function recommend(input: RecommendInput): RecommendResult {
  const { eligible, excluded } = scorePlaces(input);
  const rng = mulberry32(input.seed);
  const picked = new Set<number>();
  const genreCount = new Map<string, number>();
  const picks: Pick[] = [];
  const penalty = input.params.diversityPenalty;

  const maxLogit = Math.max(...eligible.map((e) => e.factors.logit));
  const baseWeights = eligible.map((e) => Math.exp(e.factors.logit - maxLogit));

  const take = (slot: Pick["slot"], filter: (e: ScoredPlace) => boolean): boolean => {
    const weights = eligible.map((e, i) =>
      picked.has(i) || !filter(e)
        ? 0
        : baseWeights[i]! * penalty ** (genreCount.get(e.place.genre) ?? 0),
    );
    const index = weightedIndex(weights, rng);
    if (index < 0) return false;
    picked.add(index);
    const chosen = eligible[index]!;
    genreCount.set(chosen.place.genre, (genreCount.get(chosen.place.genre) ?? 0) + 1);
    picks.push({ ...chosen, slot, reasons: reasonsFor(chosen, slot) });
    return true;
  };

  const count = Math.max(0, input.count);
  let exploreUsed = 0;
  for (let s = 0; s < Math.min(input.exploreSlots, count); s++) {
    if (!take("explore", (e) => e.explore)) break;
    exploreUsed++;
  }
  while (picks.length < count && take("regular", () => true)) {
    // keep sampling until the list is full or no place is left
  }

  picks.sort((a, b) =>
    a.slot === b.slot ? b.probability - a.probability : a.slot === "regular" ? -1 : 1,
  );

  return { seed: input.seed, picks, exploreUsed, eligibleCount: eligible.length, excluded };
}

export function reasonsFor(e: ScoredPlace, slot: Pick["slot"]): ReasonCode[] {
  const reasons: ReasonCode[] = [];
  const f = e.factors;
  if (slot === "explore") reasons.push({ code: "explore" });
  if (f.visitCount === 0) reasons.push({ code: "new" });
  else {
    // the team has been there, but some of today's people have not
    if (f.newFor.length > 0) reasons.push({ code: "new_for", members: f.newFor });
    if (f.daysSinceVisit !== null && f.daysSinceVisit >= 7)
      reasons.push({ code: "cooldown_recovered", days: f.daysSinceVisit });
  }
  if (f.visitCount >= 3) reasons.push({ code: "favorite" });
  if (f.ratingCount > 0 && f.teamRating >= 4)
    reasons.push({ code: "top_rated", rating: f.teamRating });
  if (e.place.distanceM !== null && e.place.distanceM <= 200) {
    reasons.push({ code: "near", meters: e.place.distanceM });
  }
  return reasons;
}

/**
 * Exploration credit quota (DESIGN.md 4.6). Called once per recommendation day:
 * returns the number of exploration slots and the credit after adding epsilon.
 * The caller subtracts the slots actually used.
 */
export function planExploration(
  credit: number,
  epsilon: number,
): { slots: number; credit: number } {
  const next = credit + epsilon;
  return { slots: next >= 1 ? 1 : 0, credit: next };
}
