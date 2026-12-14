import type { DateStr } from "./dates";
import type { AlgoParams } from "./params";

export interface CorePlace {
  id: string;
  name: string;
  genre: string;
  /** Distance from the team location in meters, if known. */
  distanceM: number | null;
  /** Representative price in KRW (manual value first, otherwise estimate). */
  price: number | null;
  /**
   * Shared signals from feedback tags, positive is better.
   * Sum of decayed polarities for price and wait aspects.
   */
  aspectSignal: number;
}

/** A team visit (one per team per day). */
export interface CoreVisit {
  placeId: string;
  genre: string;
  date: DateStr;
}

export interface CoreRating {
  memberId: string;
  placeId: string;
  rating: number;
}

/**
 * Where one member had lunch on a day: team visits they joined plus places they went separately.
 * Drives that member's own cooldowns (DESIGN.md 4.8).
 */
export interface CoreMemberVisit {
  memberId: string;
  placeId: string;
  genre: string;
  date: DateStr;
}

/** A participant of today's lunch. */
export interface CoreMember {
  id: string;
  /** For reasons such as "지수님은 아직 안 가 봤어요". */
  name?: string;
  budget: number | null;
  maxDistance: number | null;
}

export interface CoreBan {
  placeId: string;
  /** Exclusive end date: the ban is active while today < until. */
  until: DateStr;
  /** null = team-wide ban. A member ban applies only while that member participates. */
  memberId: string | null;
}

export interface Constraints {
  excludeGenres?: string[];
  includeGenres?: string[];
  maxDistance?: number;
  maxPrice?: number;
  excludePlaceIds?: string[];
}

export interface ScoreInput {
  today: DateStr;
  places: CorePlace[];
  visits: CoreVisit[];
  ratings: CoreRating[];
  /** Participants. Empty means "no personal data": team-level ratings are used. */
  members: CoreMember[];
  /**
   * Each participant's own lunch history. When given (and there are participants), place and genre
   * cooldowns are per member and combined by geometric mean; otherwise team visits are used.
   */
  memberVisits?: CoreMemberVisit[];
  bans: CoreBan[];
  params: AlgoParams;
  constraints?: Constraints;
}

export interface RecommendInput extends ScoreInput {
  count: number;
  /** Number of slots that must come from the exploration pool (from the credit quota). */
  exploreSlots: number;
  seed: number;
}

export type ExcludeReason =
  | "banned"
  | "excluded"
  | "genre_excluded"
  | "genre_not_included"
  | "too_far"
  | "over_budget"
  | "vetoed";

export interface Factors {
  dist: number;
  price: number;
  rating: number;
  freq: number;
  aspect: number;
  /** Team score before temperature: mean - lambda * std. */
  score: number;
  cooldown: number;
  genreCooldown: number;
  logit: number;
  teamRating: number;
  /** Number of ratings the place has received (team-wide). */
  ratingCount: number;
  visitCount: number;
  daysSinceVisit: number | null;
  /** Names of today's participants who have never eaten there (with memberVisits only). */
  newFor: string[];
}

export interface ScoredPlace {
  place: CorePlace;
  factors: Factors;
  /** Share of the softmax over all eligible places. */
  probability: number;
  explore: boolean;
}

export interface ExcludedPlace {
  place: CorePlace;
  reason: ExcludeReason;
}

export interface ScoreResult {
  eligible: ScoredPlace[];
  excluded: ExcludedPlace[];
}

export type ReasonCode =
  | { code: "explore" }
  | { code: "new" }
  | { code: "new_for"; members: string[] }
  | { code: "cooldown_recovered"; days: number }
  | { code: "favorite" }
  | { code: "top_rated"; rating: number }
  | { code: "near"; meters: number };

export interface Pick extends ScoredPlace {
  slot: "regular" | "explore";
  reasons: ReasonCode[];
}

export interface RecommendResult {
  seed: number;
  picks: Pick[];
  exploreUsed: number;
  eligibleCount: number;
  excluded: ExcludedPlace[];
}
