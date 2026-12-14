import type { ReasonCode } from "../../core";
import { TAGS } from "../../domain/aspects";
import { genreLabel } from "../../domain/genres";
import { formatDistance, formatPrice, reasonText } from "../../domain/reasons";
import type { SlackCardLine } from "../../store/schema";

/** Block Kit builders (DESIGN.md 5.1, 5.2, 5.4). Pure: data in, blocks out. */

export type Block = Record<string, unknown>;

const plain = (text: string) => ({ type: "plain_text", text, emoji: true });
const mrkdwn = (text: string) => ({ type: "mrkdwn", text });
const section = (text: string, accessory?: Block): Block =>
  accessory
    ? { type: "section", text: mrkdwn(text), accessory }
    : { type: "section", text: mrkdwn(text) };
const context = (text: string): Block => ({ type: "context", elements: [mrkdwn(text)] });
const button = (
  action_id: string,
  text: string,
  value: string,
  style?: "primary" | "danger",
): Block => ({ type: "button", action_id, text: plain(text), value, ...(style ? { style } : {}) });
const actions = (elements: Block[], block_id?: string): Block => ({
  type: "actions",
  ...(block_id ? { block_id } : {}),
  elements,
});

/** Escapes text for mrkdwn. */
export const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

// ── lunch card ───────────────────────────────────────────────────────────────

export interface PickForCard {
  place: {
    id: string;
    name: string;
    genre: string;
    distanceM: number | null;
    price: number | null;
  };
  reasons: ReasonCode[];
}

export function cardLines(picks: PickForCard[]): SlackCardLine[] {
  return picks.map((p) => {
    const facts = [
      genreLabel(p.place.genre),
      formatDistance(p.place.distanceM),
      formatPrice(p.place.price),
    ]
      .filter((f) => f && f !== "-")
      .join(" · ");
    const reasons = p.reasons.map(reasonText).join(" · ");
    return {
      placeId: p.place.id,
      text: `*${esc(p.place.name)}*${facts ? ` · ${facts}` : ""}${reasons ? `\n_${esc(reasons)}_` : ""}`,
    };
  });
}

export interface CardState {
  date: string;
  lines: SlackCardLine[];
  confirmed: { placeId: string; name: string; by: string | null } | null;
  skipped: string[];
  /** Team totals only (DESIGN.md 8.2): never who answered what, or through which channel. */
  feedback?: { responses: number; average: number | null; tags: [string, number][] } | null;
}

export function lunchCard(state: CardState): { text: string; blocks: Block[] } {
  const blocks: Block[] = [{ type: "header", text: plain(`🍚 오늘의 JMC (${state.date})`) }];
  state.lines.forEach((line, i) => {
    const chosen = state.confirmed?.placeId === line.placeId;
    blocks.push(
      section(
        `${chosen ? "✅" : `${i + 1})`} ${line.text}`,
        button(
          `jmc_pick_${i}`,
          chosen ? "확정됨" : "여기로",
          line.placeId,
          chosen ? "primary" : undefined,
        ),
      ),
    );
  });
  const status: string[] = [];
  if (state.confirmed) {
    const inList = state.lines.some((l) => l.placeId === state.confirmed!.placeId);
    status.push(
      `✅ ${state.confirmed.by ? `${esc(state.confirmed.by)}님이 ` : ""}*${esc(state.confirmed.name)}*(으)로 확정했어요${inList ? "" : " (목록 밖)"}`,
    );
  }
  if (state.skipped.length) status.push(`🙅 오늘 패스: ${state.skipped.map(esc).join(", ")}`);
  if (state.feedback?.responses) {
    const f = state.feedback;
    status.push(
      [
        `💬 피드백 ${f.responses}명`,
        ...(f.average !== null ? [`평균 ★${f.average.toFixed(1)}`] : []),
        ...f.tags.slice(0, 3).map(([label, n]) => `${esc(label)} ${n}`),
      ].join(" · "),
    );
  }
  if (status.length) blocks.push(section(status.join("\n")));
  blocks.push(
    actions([
      button("jmc_reroll", "🔄 다시 뽑기", "reroll"),
      button("jmc_skip", "🙅 오늘 패스", "skip"),
    ]),
  );
  blocks.push(context("스레드에 `2번`, `오늘은 국밥 감`, `중식 말고 다시`처럼 답장해도 돼요."));
  const names = state.lines.map((l) => l.text.match(/^\*(.+?)\*/)?.[1] ?? "").join(" / ");
  const text = state.confirmed
    ? `🍚 오늘은 ${state.confirmed.name}(으)로 확정했어요`
    : `🍚 오늘의 JMC: ${names}`;
  return { text, blocks };
}

// ── feedback DM ──────────────────────────────────────────────────────────────

/** Checkbox groups allow at most 10 options. */
export const FEEDBACK_TAGS = [
  "tasty",
  "bland",
  "salty",
  "cheap",
  "pricey",
  "big-portion",
  "small-portion",
  "no-wait",
  "waiting",
  "far",
] as const;

export const fbValue = (teamId: string, date: string, placeId: string) =>
  `${teamId}|${date}|${placeId}`;

export function parseFbValue(v: string): { teamId: string; date: string; placeId: string } {
  const [teamId = "", date = "", placeId = ""] = v.split("|");
  return { teamId, date, placeId };
}

export function feedbackForm(opts: {
  teamId: string;
  date: string;
  place: { id: string; name: string };
  question?: string;
}): { text: string; blocks: Block[] } {
  const v = fbValue(opts.teamId, opts.date, opts.place.id);
  const q = opts.question ?? `오늘 *${esc(opts.place.name)}* 가셨나요?`;
  return {
    text: `${opts.place.name} 어땠어요?`,
    blocks: [
      section(`${q}\n별점과 태그를 고르고 *보내기*를 눌러 주세요. 안 해도 괜찮아요.`),
      actions(
        [
          {
            type: "radio_buttons",
            action_id: "jmc_fb_rating",
            options: [5, 4, 3, 2, 1].map((n) => ({
              text: plain(`${"★".repeat(n)}${"☆".repeat(5 - n)}`),
              value: String(n),
            })),
          },
          {
            type: "checkboxes",
            action_id: "jmc_fb_tags",
            options: FEEDBACK_TAGS.map((t) => ({ text: plain(TAGS[t]!.label), value: t })),
          },
        ],
        "jmc_fb_input",
      ),
      actions([
        button("jmc_fb_submit", "보내기", v, "primary"),
        button("jmc_fb_other", "다른 곳 갔어요", v),
        button("jmc_fb_none", "안 먹음 / 따로", v),
      ]),
    ],
  };
}

export function feedbackWhere(opts: {
  teamId: string;
  date: string;
  candidates: { id: string; name: string }[];
}): { text: string; blocks: Block[] } {
  const v = fbValue(opts.teamId, opts.date, "");
  return {
    text: "오늘 점심 어디서 드셨어요?",
    blocks: [
      section("오늘 점심 어디서 드셨어요? 안 알려줘도 괜찮아요."),
      actions([
        ...opts.candidates
          .slice(0, 5)
          .map((c, i) =>
            button(`jmc_fb_place_${i}`, c.name, fbValue(opts.teamId, opts.date, c.id)),
          ),
        button("jmc_fb_other", "다른 곳", v),
        button("jmc_fb_none", "안 먹음 / 따로", v),
      ]),
    ],
  };
}

/** Raw Slack `state.values` → rating and tags of the feedback form. */
export function readFeedbackState(values: any): { rating: number | null; tags: string[] } {
  let rating: number | null = null;
  let tags: string[] = [];
  for (const block of Object.values(values ?? {}) as any[]) {
    if (block?.jmc_fb_rating?.selected_option)
      rating = Number(block.jmc_fb_rating.selected_option.value);
    if (block?.jmc_fb_tags?.selected_options)
      tags = block.jmc_fb_tags.selected_options.map((o: any) => String(o.value));
  }
  return { rating, tags };
}

// ── misc ─────────────────────────────────────────────────────────────────────

export function textBlocks(text: string, undo?: { teamId: string; eventId: number }): Block[] {
  const blocks: Block[] = [section(text)];
  if (undo)
    blocks.push(actions([button("jmc_undo", "되돌리기", `${undo.teamId}|${undo.eventId}`)]));
  return blocks;
}

export function confirmBlocks(teamId: string, summary: string, token: string): Block[] {
  return [
    section(`⚠️ ${esc(summary)}\n계속할까요?`),
    actions([
      button("jmc_confirm", "확인", `${teamId}|${token}`, "danger"),
      button("jmc_cancel", "취소", `${teamId}|${token}`),
    ]),
  ];
}

export function linkPromptBlocks(
  teamId: string,
  candidates: { id: string; name: string }[],
): Block[] {
  return [
    section(
      "JMC에 이미 같은 이름의 팀원이 있어요. 본인이라면 연결해 주세요. 그동안의 기록이 이어져요.",
    ),
    actions([
      ...candidates
        .slice(0, 4)
        .map((c, i) =>
          button(`jmc_link_yes_${i}`, `네, 제가 ${c.name}이에요`, `${teamId}|${c.id}`, "primary"),
        ),
      button("jmc_link_no", "아니요, 새로 등록할게요", teamId),
    ]),
  ];
}
