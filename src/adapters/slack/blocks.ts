import type { ReasonCode } from "../../core";
import { TAGS } from "../../domain/aspects";
import { genreLabel } from "../../domain/genres";
import { formatDistance, formatPrice, reasonText } from "../../messages/common";
import { slack as M } from "../../messages/slack";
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
  const blocks: Block[] = [{ type: "header", text: plain(M.card.header(state.date)) }];
  state.lines.forEach((line, i) => {
    const chosen = state.confirmed?.placeId === line.placeId;
    blocks.push(
      section(
        `${chosen ? "✅" : `${i + 1})`} ${line.text}`,
        button(
          `jmc_pick_${i}`,
          chosen ? M.card.picked : M.card.pick,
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
      M.card.confirmed(
        state.confirmed.by ? esc(state.confirmed.by) : null,
        esc(state.confirmed.name),
        inList,
      ),
    );
  }
  if (state.skipped.length) status.push(M.card.skipped(state.skipped.map(esc).join(", ")));
  if (state.feedback?.responses) {
    const f = state.feedback;
    status.push(
      [
        M.card.feedbackCount(f.responses),
        ...(f.average !== null ? [M.card.feedbackAverage(f.average.toFixed(1))] : []),
        ...f.tags.slice(0, 3).map(([label, n]) => `${esc(label)} ${n}`),
      ].join(" · "),
    );
  }
  if (status.length) blocks.push(section(status.join("\n")));
  blocks.push(
    actions([
      button("jmc_reroll", M.card.reroll, "reroll"),
      button("jmc_skip", M.card.skip, "skip"),
    ]),
  );
  blocks.push(context(M.card.hint));
  const names = state.lines.map((l) => l.text.match(/^\*(.+?)\*/)?.[1] ?? "").join(" / ");
  const text = state.confirmed
    ? M.card.notifyConfirmed(state.confirmed.name)
    : M.card.notifyCandidates(names);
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
  const q = opts.question ?? M.feedback.question(esc(opts.place.name));
  return {
    text: M.feedback.notify(opts.place.name),
    blocks: [
      section(`${q}\n${M.feedback.formHint}`),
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
        button("jmc_fb_submit", M.feedback.submit, v, "primary"),
        button("jmc_fb_other", M.feedback.otherPlace, v),
        button("jmc_fb_none", M.feedback.none, v),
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
    text: M.feedback.where,
    blocks: [
      section(M.feedback.whereHint),
      actions([
        ...opts.candidates
          .slice(0, 5)
          .map((c, i) =>
            button(`jmc_fb_place_${i}`, c.name, fbValue(opts.teamId, opts.date, c.id)),
          ),
        button("jmc_fb_other", M.feedback.otherPlaceShort, v),
        button("jmc_fb_none", M.feedback.none, v),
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

/** Slack rejects a section text over 3000 characters and a message over 50 blocks. */
export const SECTION_LIMIT = 3000;
const MAX_SECTIONS = 45;

/**
 * Splits text into section-sized chunks at line breaks. A ``` code block (table output) is
 * closed and reopened in every chunk so each one still renders as code.
 */
export function chunkText(text: string, limit = SECTION_LIMIT): string[] {
  const fenced = text.startsWith("```") && text.endsWith("```") && text.length > 6;
  const body = fenced ? text.slice(3, -3) : text;
  const room = limit - (fenced ? 6 : 0);
  const chunks: string[] = [];
  let cur = "";
  const push = () => {
    if (cur) chunks.push(fenced ? `\`\`\`${cur}\`\`\`` : cur);
    cur = "";
  };
  for (const raw of body.split("\n")) {
    // a single line longer than a chunk is cut hard
    for (let line = raw; ; ) {
      const piece = line.slice(0, room);
      const next = cur ? `${cur}\n${piece}` : piece;
      if (next.length > room) {
        push();
        cur = piece;
      } else cur = next;
      line = line.slice(room);
      if (!line) break;
      push();
    }
  }
  push();
  return chunks.length ? chunks : [text];
}

export function textBlocks(text: string, undo?: { teamId: string; eventId: number }): Block[] {
  let chunks = chunkText(text);
  if (chunks.length > MAX_SECTIONS)
    chunks = [...chunks.slice(0, MAX_SECTIONS), M.reply.omitted(chunks.length - MAX_SECTIONS)];
  const blocks: Block[] = chunks.map((c) => section(c));
  if (undo)
    blocks.push(actions([button("jmc_undo", M.reply.undo, `${undo.teamId}|${undo.eventId}`)]));
  return blocks;
}

export function confirmBlocks(teamId: string, summary: string, token: string): Block[] {
  return [
    section(M.reply.confirmAsk(esc(summary))),
    actions([
      button("jmc_confirm", M.reply.confirmYes, `${teamId}|${token}`, "danger"),
      button("jmc_cancel", M.reply.confirmNo, `${teamId}|${token}`),
    ]),
  ];
}

export function linkPromptBlocks(
  teamId: string,
  candidates: { id: string; name: string }[],
): Block[] {
  return [
    section(M.member.linkPrompt),
    actions([
      ...candidates
        .slice(0, 4)
        .map((c, i) =>
          button(`jmc_link_yes_${i}`, M.member.linkYes(c.name), `${teamId}|${c.id}`, "primary"),
        ),
      button("jmc_link_no", M.member.linkNo, teamId),
    ]),
  ];
}
