import type { ExcludeReason, ReasonCode } from "../core";

/** Small texts shared by every channel. See ./index.ts. */
export const common = {
  /** An empty table. */
  none: "(없음)",
} as const;

// ── recommendation reasons, prices and distances (CLI and Slack) ──────────────

/** Korean text for recommendation reasons, shared by CLI and Slack. */
export function reasonText(r: ReasonCode): string {
  switch (r.code) {
    case "explore":
      return "🆕 탐험 슬롯";
    case "new":
      return "아직 안 가본 곳";
    case "new_for":
      return r.members.length <= 2
        ? `${r.members.join("·")}님은 아직 안 가 봤어요`
        : `${r.members.length}명은 아직 안 가 봤어요`;
    case "cooldown_recovered":
      return `${r.days}일 만에 다시 추천`;
    case "favorite":
      return "자주 가는 곳";
    case "top_rated":
      return `평점 ${r.rating.toFixed(1)}`;
    case "near":
      return `가까움 (${r.meters}m)`;
  }
}

export const EXCLUDE_REASON_TEXT: Record<ExcludeReason, string> = {
  banned: "밴 중",
  excluded: "오늘 이미 보여줌",
  genre_excluded: "제외한 장르",
  genre_not_included: "선택한 장르가 아님",
  too_far: "최대 거리 초과",
  over_budget: "예산 초과",
  vetoed: "참여자 평점이 너무 낮음",
};

export function formatPrice(price: number | null): string {
  if (price === null) return "-";
  if (price >= 9_500) {
    const man = Math.round(price / 1000) / 10;
    return `~${Number.isInteger(man) ? man : man.toFixed(1)}만원`;
  }
  return `~${Math.round(price / 1000)}천원`;
}

export function formatDistance(m: number | null): string {
  if (m === null) return "-";
  return m >= 1000 ? `${(m / 1000).toFixed(1)}km` : `${m}m`;
}
