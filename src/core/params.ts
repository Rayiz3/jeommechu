/**
 * Algorithm parameters (DESIGN.md chapter 4). Defaults are provisional until
 * the simulator (4.10) produces evidence for better values.
 */
export interface AlgoParams {
  /** Distance scale in meters: preference drops by e for every d0 meters. */
  d0: number;
  betaDist: number;
  betaPrice: number;
  betaRating: number;
  betaFreq: number;
  /** Weight of shared place signals from feedback tags (price, wait). */
  betaAspect: number;
  /** Half-life of the visit count used for frequency preference. */
  freqHalfLifeDays: number;
  /** Pseudo-count m of the Bayesian rating average. */
  ratingPriorWeight: number;
  /** Place cooldown: multiplier right after a visit. */
  cooldownFloor: number;
  /** Place cooldown recovery time constant. */
  cooldownTauDays: number;
  /** Genre load decay time constant. */
  genreTauDays: number;
  /** Strength of the genre cooldown. */
  genreAlpha: number;
  /** Softmax temperature ("adventure level"). */
  temperature: number;
  /** Exploration credit added per recommendation day. */
  exploreEpsilon: number;
  /** Places with fewer team visits than this belong to the exploration pool. */
  exploreMinVisits: number;
  /** Multiplier applied to a genre each time it is already picked in the same list. */
  diversityPenalty: number;
  /** A participant whose own average rating is at or below this vetoes the place. */
  miseryThreshold: number;
  /** Team score = mean - lambda * standard deviation of member scores. */
  disagreementLambda: number;
}

export const DEFAULT_PARAMS: AlgoParams = {
  d0: 300,
  betaDist: 1,
  betaPrice: 1,
  betaRating: 1.5,
  betaFreq: 0.5,
  betaAspect: 0.3,
  freqHalfLifeDays: 60,
  ratingPriorWeight: 3,
  cooldownFloor: 0.05,
  cooldownTauDays: 5,
  genreTauDays: 3,
  genreAlpha: 0.8,
  temperature: 1,
  exploreEpsilon: 0.25,
  exploreMinVisits: 2,
  diversityPenalty: 0.3,
  miseryThreshold: 1.5,
  disagreementLambda: 0.5,
};
