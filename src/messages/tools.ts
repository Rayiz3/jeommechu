import { table } from "../adapters/table";
import { aspectLabel } from "../domain/aspects";
import { genreLabel } from "../domain/genres";
import { EXCLUDE_REASON_TEXT, formatDistance, formatPrice, reasonText } from "./common";

/**
 * Tool results: how each tool's result reads in the CLI, Slack replies and MCP (DESIGN.md 5.6).
 * One entry per tool name. Edit the wording; keep the `${...}` values. See ./index.ts.
 */

type Any = any;

const BASIS: Record<string, string> = {
  confirm: "점심 확정",
  feedback: "피드백",
  report: "방문 기록",
};

const pct = (p: number) => `${(p * 100).toFixed(p < 0.1 ? 1 : 0)}%`;

function placeLine(p: Any): string {
  return [p.name, p.genreLabel, formatDistance(p.distanceM), formatPrice(p.price)].join(" · ");
}

function placeRows(list: Any[]): string {
  return table(
    list.map((p) => [
      p.id,
      p.name +
        (p.aliases.length ? ` (${p.aliases.join(", ")})` : "") +
        (p.removed ? " (제거됨)" : ""),
      p.genreLabel,
      formatDistance(p.distanceM),
      formatPrice(p.price),
    ]),
    ["ID", "이름", "장르", "거리", "가격"],
  );
}

function picks(list: Any[]): string {
  if (!list?.length) return "추천할 수 있는 지점이 없어요. 지점을 추가하거나 조건을 풀어주세요.";
  return list
    .map((p: Any, i: number) => {
      const reasons = (p.reasons ?? []).map(reasonText).join(", ");
      return `${i + 1}) ${placeLine(p.place)}  [${pct(p.probability)}]${reasons ? `  ${reasons}` : ""}\n   ${p.place.id}`;
    })
    .join("\n");
}

function today(t: Any): string {
  const lines = [`📅 ${t.date}`];
  if (t.candidates.length) {
    lines.push("오늘의 후보:");
    t.candidates.forEach((c: Any, i: number) => {
      lines.push(
        `  ${i + 1}) ${placeLine(c.place)}${c.slot === "explore" ? "  🆕 탐험 슬롯" : ""}   ${c.place.id}`,
      );
    });
  } else lines.push("아직 오늘의 추천이 없어요.");
  lines.push(
    t.confirmed
      ? `✅ 확정: ${t.confirmed.place.name}${t.confirmed.by ? ` (${t.confirmed.by})` : ""}`
      : "⏳ 아직 확정 전",
  );
  if (t.skipped.length) lines.push(`🙅 패스: ${t.skipped.join(", ")}`);
  lines.push(`💬 피드백 ${t.feedbackCount}명${t.myFeedbackGiven ? " (나 포함)" : ""}`);
  if (t.myPendingFeedback?.length) lines.push(pending(t.myPendingFeedback));
  return lines.join("\n");
}

export function scheduleLine(s: { lunchAt: string; feedbackAt: string }): string {
  return `🕛 점심 안내·추천 ${s.lunchAt} · 💬 후기 질문 ${s.feedbackAt}`;
}

function pending(items: Any[]): string {
  if (!items.length) return "📝 남길 피드백이 없어요.";
  return [
    "📝 아직 피드백을 안 남긴 점심:",
    ...items.map((p: Any) =>
      p.place
        ? `  · ${p.date} ${p.place.name}   ${p.place.id}`
        : `  · ${p.date} 어디 갔는지 모름 (후보: ${p.candidates.map((c: Any) => c.name).join(", ")})`,
    ),
  ].join("\n");
}

function factors(f: Any): string {
  if (!f) return "";
  return [
    `점수 ${f.score.toFixed(2)} (거리 ${f.dist.toFixed(2)}, 가격 ${f.price.toFixed(2)}, 평점 ${f.rating.toFixed(2)}, 빈도 ${f.freq.toFixed(2)}, 태그 ${f.aspect.toFixed(2)})`,
    `쿨타임 ×${f.cooldown.toFixed(2)} · 장르 쿨타임 ×${f.genreCooldown.toFixed(2)}`,
    `팀 평점(보정) ${f.teamRating.toFixed(2)} · 방문 ${f.visitCount}회${f.daysSinceVisit !== null ? ` · 마지막 방문 ${f.daysSinceVisit}일 전` : ""}`,
  ].join("\n");
}

function tags(t: Record<string, number>): string {
  const e = Object.entries(t ?? {});
  return e.length ? e.map(([k, v]) => `${k} ${v}`).join(", ") : "-";
}

export const toolResults: Record<string, (r: Any) => string> = {
  search_places: (r) => placeRows(r),
  list_places: (r) => `${placeRows(r.places)}\n(${r.total}곳)`,
  search_map: (r) =>
    table(
      r.map((p: Any, i: number) => [
        String(i + 1),
        p.name,
        genreLabel(p.genre),
        formatDistance(p.distanceM),
        p.address ?? "",
      ]),
      ["#", "이름", "장르", "거리", "주소"],
    ),
  get_place: (r) => {
    const rec = r.recommendation;
    return [
      `${r.name} (${r.id})${r.removed ? "  [풀에서 제거됨]" : ""}`,
      `${r.genreLabel} · ${formatDistance(r.distanceM)} · ${formatPrice(r.price)}${r.address ? ` · ${r.address}` : ""}`,
      r.aliases.length ? `별칭: ${r.aliases.join(", ")}` : null,
      r.hours ? `영업시간: ${r.hours}` : null,
      r.note ? `메모: ${r.note}` : null,
      `평점: ${r.teamRating?.toFixed(1) ?? "-"} (${r.ratingCount}건)${r.myAverage ? ` · 내 평균 ${r.myAverage.toFixed(1)}` : ""}`,
      `방문: ${r.visitCount}회${r.lastVisit ? ` · 마지막 ${r.lastVisit}` : ""}`,
      r.bannedUntil ? `밴: ${r.bannedUntil}까지` : null,
      `태그: ${tags(r.tags)}`,
      rec
        ? "excludedReason" in rec
          ? `오늘 추천: 제외 (${EXCLUDE_REASON_TEXT[rec.excludedReason as keyof typeof EXCLUDE_REASON_TEXT]})`
          : `오늘 추천 확률: ${pct(rec.probability)}`
        : null,
    ]
      .filter(Boolean)
      .join("\n");
  },
  add_place: (r) => `➕ 추가했어요: ${placeLine(r)}  (${r.id})`,
  add_places: (r) =>
    [
      r.dryRun
        ? `🔎 미리보기: 새로 추가될 곳 ${r.added}곳 (이미 있음 ${r.skipped.length})`
        : `📥 ${r.added}곳을 추가했어요 (이미 있음 ${r.skipped.length})`,
      ...r.skipped.slice(0, 30).map((name: string) => `  - 건너뜀: ${name}`),
      r.skipped.length > 30 ? `  … 외 ${r.skipped.length - 30}곳` : "",
    ]
      .filter(Boolean)
      .join("\n"),
  import_places: (r) =>
    [
      r.dryRun
        ? `🔎 미리보기: ${r.fetched}곳 중 새로 추가될 곳 ${r.toAdd}곳 (이미 있음 ${r.skippedExisting})`
        : `📥 ${r.added}곳을 추가했어요 (이미 있음 ${r.skippedExisting})`,
      ...r.preview.map(
        (p: Any) => `  · ${p.name} (${genreLabel(p.genre)}, ${formatDistance(p.distanceM)})`,
      ),
      r.toAdd > r.preview.length ? `  … 외 ${r.toAdd - r.preview.length}곳` : "",
    ]
      .filter(Boolean)
      .join("\n"),
  update_place: (r) => `✏️ 수정했어요: ${r.place.name} (${r.changed.join(", ")})`,
  add_place_alias: (r) =>
    `🏷️ ${r.place.name}에 별칭을 붙였어요: ${r.added.join(", ")} (전체: ${r.place.aliases.join(", ")})`,
  remove_place_alias: (r) =>
    `🏷️ ${r.place.name}에서 별칭을 뗐어요: ${r.removed.join(", ")} (남은 별칭: ${r.place.aliases.join(", ") || "없음"})`,
  remove_place: (r) => `🗑️ 풀에서 제거했어요: ${r.name}`,
  restore_place: (r) => `♻️ 복원했어요: ${r.name}`,
  get_today: today,
  get_pending_feedback: (r) => pending(r.pending),
  decline_feedback: (r) => `🙆 ${r.date} 점심은 피드백을 건너뛸게요`,
  list_members: (r) =>
    table(
      r.map((m: Any) => [
        m.name,
        m.role,
        m.slackLinked ? "연결" : "-",
        m.active ? "" : "빠짐",
        m.id,
      ]),
      ["이름", "역할", "Slack", "상태", "ID"],
    ),
  add_member: (r) =>
    `👤 ${r.member.name}: ${{ created: "추가했어요", linked: "Slack 계정을 연결했어요", reactivated: "다시 팀원으로 돌아왔어요" }[r.action as string]} (${r.member.role})`,
  set_member_role: (r) =>
    r.changed
      ? `👤 ${r.member.name}: ${r.member.role}`
      : `👤 ${r.member.name}은(는) 이미 ${r.member.role}예요`,
  remove_member: (r) =>
    r.action === "deleted"
      ? `👤 삭제했어요: ${r.member.name}`
      : `👤 ${r.member.name}을(를) 팀에서 뺐어요 (기록이 있어서 비활성으로 남겼어요)`,
  open_today: (r) => (r.picks ? `🍚 오늘의 JMC\n${picks(r.picks)}` : today(r.today)),
  recommend: (r) => picks(r.picks),
  reroll_today: (r) => `🔄 다시 뽑았어요\n${picks(r.picks)}`,
  confirm_choice: (r) =>
    `✅ 오늘은 ${r.confirmed.name}(으)로 확정했어요${r.changedFrom ? " (변경)" : ""}`,
  skip_today: (r) =>
    r.member
      ? `🙅 ${r.member}님은 오늘 같이 안 드시는 걸로 표시했어요`
      : "🙅 오늘은 패스로 표시했어요",
  explain_recommendation: (r) =>
    r.eligible
      ? `${r.place.name}: 오늘 추천 확률 ${pct(r.probability)} (${r.rank}/${r.eligibleCount}위)${r.explore ? " · 탐험 풀" : ""}\n${factors(r.factors)}`
      : `${r.place.name}: 오늘은 추천 대상이 아니에요 (${EXCLUDE_REASON_TEXT[r.excludedReason as keyof typeof EXCLUDE_REASON_TEXT]})`,
  report_visit: (r) =>
    r.personal
      ? `📍 ${r.member}님이 ${r.date}에 ${r.place.name}에서 따로 드신 걸로 기록했어요`
      : `📍 ${r.date} 방문을 ${r.place.name}(으)로 기록했어요${r.replaced ? " (정정)" : ""}`,
  submit_feedback: (r) =>
    `💬 ${r.place.name} 피드백을 ${r.overwritten ? "수정" : "저장"}했어요${r.visitRecorded ? " (방문도 기록)" : ""}`,
  get_team_feedback: (r) =>
    r.responses === 0
      ? `${r.date}: 아직 피드백이 없어요.`
      : [
          `${r.date} 팀 피드백 ${r.responses}명`,
          ...r.places.map(
            (p: Any) =>
              `  ${p.place.name}: ${p.responses}명 · 평균 ${p.averageRating?.toFixed(1) ?? "-"} · ${tags(p.tags)}`,
          ),
        ].join("\n"),
  get_history: (r) =>
    r.scope === "team"
      ? table(
          r.visits.map((v: Any) => [
            v.date,
            v.name,
            genreLabel(v.genre),
            BASIS[v.basis] ?? v.basis,
          ]),
          ["날짜", "지점", "장르", "근거"],
        )
      : table(
          r.feedback.map((f: Any) => [
            f.date,
            f.name,
            f.rating ? "★".repeat(f.rating) : "-",
            f.aspects.map(aspectLabel).join(", "),
            f.note ?? "",
          ]),
          ["날짜", "지점", "평점", "태그", "메모"],
        ),
  ban_place: (r) =>
    `🚫 ${r.place.name}: ${r.until} 전까지 ${r.scope === "me" ? "나만" : "팀 전체"} 숨겨요`,
  unban_place: (r) => `✅ ${r.place.name} 밴을 해제했어요`,
  list_bans: (r) =>
    table(
      r.map((b: Any) => [
        b.place.name,
        b.until,
        b.scope === "team" ? "팀" : `개인(${b.member})`,
        b.reason ?? "",
      ]),
      ["지점", "까지", "범위", "사유"],
    ),
  get_stats: (r) => {
    const lines = [
      `📊 ${r.scope} · ${r.period} (${r.since} 이후)`,
      `방문 ${r.visitCount}회 · 피드백 ${r.feedbackCount}건`,
    ];
    if (r.visitsByGenre) lines.push(`장르별: ${tags(r.visitsByGenre)}`);
    if (r.visitsByPlace?.length)
      lines.push(`지점별: ${r.visitsByPlace.map((p: Any) => `${p.name} ${p.count}`).join(", ")}`);
    if (r.avgRating !== undefined) lines.push(`평균 평점: ${r.avgRating?.toFixed(2) ?? "-"}`);
    if (r.topRated?.length)
      lines.push(
        `평점 상위: ${r.topRated.map((p: Any) => `${p.name} ${p.avg.toFixed(1)}(${p.count})`).join(", ")}`,
      );
    if (r.tags) lines.push(`태그: ${tags(r.tags)}`);
    if (r.avgDistanceM !== undefined)
      lines.push(
        `평균 거리: ${formatDistance(r.avgDistanceM === null ? null : Math.round(r.avgDistanceM))}`,
      );
    if (r.spendEstimate)
      lines.push(
        `1인 지출 추정: ${r.spendEstimate.perPersonTotal.toLocaleString()}원 (가격 아는 방문 ${r.spendEstimate.knownVisits}회)`,
      );
    if (r.explorationRate !== undefined)
      lines.push(`탐험 비율: ${r.explorationRate === null ? "-" : pct(r.explorationRate)}`);
    if (r.coverage !== undefined)
      lines.push(`커버리지: ${r.coverage === null ? "-" : pct(r.coverage)} (풀 ${r.poolSize}곳)`);
    return lines.join("\n");
  },
  get_settings: (r) =>
    `${r.schedule ? `${scheduleLine(r.schedule)}\n` : ""}${JSON.stringify(r, null, 2)}`,
  update_settings: (r) =>
    r.schedule
      ? `⚙️ 팀 설정을 바꿨어요\n${scheduleLine(r.schedule)}`
      : `⚙️ 설정을 바꿨어요\n${JSON.stringify(r.settings, null, 2)}`,
  undo: (r) => `↩️ 되돌렸어요: #${r.undoneEventId} ${r.tool}`,
};

/** Fallback for a confirmed tool without its own entry. */
export const confirmDone = (summary: string) => `완료: ${summary}`;

/** What a tool is about to do, shown when it asks for confirmation (destructive tools). */
export const summaries = {
  fallback: (tool: string) => `${tool} 실행`,
  setRole: (member: string, role: string) => `${member}의 역할을 ${role}(으)로 바꿔요`,
  removeMember: (member: string) => `${member}을(를) 팀에서 빼요 (기록이 있으면 비활성으로 남겨요)`,
  addPlaces: (n: number) => `지점 ${n}곳을 한꺼번에 풀에 추가할게요. 이미 있는 곳은 건너뛰어요.`,
  importPlaces: (radius: number) =>
    `팀 위치 반경 ${radius}m의 음식점을 지도에서 가져와 풀에 추가해요.`,
  removePlace: (place: string, reason?: string | null) =>
    `'${place}'을(를) 풀에서 제거해요${reason ? ` (사유: ${reason})` : ""}. 기록은 남고 복원할 수 있어요.`,
  teamSettings: (patch: string) => `팀 설정을 바꿔요: ${patch}`,
};
