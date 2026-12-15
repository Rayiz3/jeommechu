import { type Genre, parseGenre } from "../domain/genres";

/**
 * Fast path for the most common Slack replies (DESIGN.md 5.1, 6.1). Handles them without an LLM so
 * Slack works with buttons + short replies even when no LLM is configured. Anything else → null.
 */

export interface ToolCall {
  name: string;
  input: Record<string, unknown>;
}

export type TextContext = "card" | "mention" | "dm";

export interface PlaceHit {
  id: string;
  name: string;
  match: number;
}

export interface RuleEnv {
  context: TextContext;
  /** Today's card candidates in order, for "2번". */
  candidates: { placeId: string; name: string }[];
  findPlaces: (query: string) => PlaceHit[] | Promise<PlaceHit[]>;
}

/** Removes Slack mentions and links: `<@U123>`, `<@U123|name>`, `<#C1|ch>`, `<https://…>`. */
export function stripSlackMarkup(text: string): string {
  return text
    .replace(/<[@#!][^>]*>/g, " ")
    .replace(/<https?:[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const SKIP =
  /^(오늘\s*)?(같이\s*)?(패스|pass|도시락|안\s*먹(어|음|을래|어요)?|따로(\s*먹(어|음|을게))?|저는?\s*빠질게(요)?)[.!~ ]*$/i;
/** Someone else not joining: "<@U…> 오늘 같이 안 먹어요", "지수님은 오늘 빠져요". */
const OTHER_SKIP_TAIL =
  "\\s*(?:님|씨)?\\s*(?:은|는|도)?\\s*(?:오늘(?:은)?\\s*)?(?:점심\\s*)?(?:같이\\s*)?(?:안\\s*(?:먹|드|와|감|가)|못\\s*(?:먹|드|와|가)|빠(?:져|짐|질)|불참|따로|도시락|외근|휴가|연차|재택)";
const OTHER_SKIP_MENTION = new RegExp(`<@([A-Z0-9_]+)(?:\\|[^>]*)?>${OTHER_SKIP_TAIL}`);
const OTHER_SKIP_NAME = new RegExp(
  `^(?:오늘\\s*)?([가-힣A-Za-z][가-힣A-Za-z0-9 ]{0,15}?)\\s*(?:님|씨)${OTHER_SKIP_TAIL}`,
);

/**
 * Someone eating elsewhere: "지수님은 따로 마라탕 먹었대", "<@U…> 어제 김밥천국 따로 갔어요",
 * "저 오늘 따로 국밥 먹었어요". Group 1 is who, 2 is the rest (date words and the place).
 */
const ELSEWHERE_WHO =
  /^(?:(?:어제|오늘)\s*)?(<@[A-Z0-9_]+(?:\|[^>]*)?>|[가-힣A-Za-z][가-힣A-Za-z0-9]{0,15}?\s*(?:님|씨)|저|전|나|난|제가|내가)\s*(?:은|는|도|이|가)?\s+(.+)$/;
const ELSEWHERE_TAIL =
  /\s*(?:에서|으로|로)?\s*(?:따로\s*)?(?:먹었|먹음|먹어|먹는|드셨|드심|갔|감|가셨|다녀왔)[가-힣]*[.!~ ]*$/;

function elsewhere(raw: string, context: TextContext): { who: string; rest: string } | null {
  const addressed = context === "mention" ? raw.replace(/^\s*<@[^>]+>\s*/, "") : raw;
  const m = ELSEWHERE_WHO.exec(addressed.trim());
  if (!m || !/따로/.test(m[2]!)) return null;
  const who = /^<@/.test(m[1]!)
    ? m[1]!.replace(/\|[^>]*>$/, ">")
    : /^(저|전|나|난|제가|내가)$/.test(m[1]!)
      ? "me"
      : m[1]!.replace(/\s*(님|씨)$/, "");
  return { who, rest: m[2]! };
}

const REROLL =
  /^(다시(\s*뽑아(줘)?|\s*추천(해\s*줘)?)?|다른\s*(거|곳|데)(\s*추천(해\s*줘)?)?|리롤|reroll)[.!~ ]*$/i;
const EXCLUDE_REROLL = /^(.+?)\s*(은|는)?\s*말고(\s*(다시|다른\s*(거|곳|데)))?[.!~ ]*$/;
const NUMBER = /^(\d)\s*(번|번째|번으로)?(\s*(가자|갈래|감|으로|로|요|!|\.)*)?$/;
const PLACE_WRAP =
  /^(?:오늘(?:은|도)?\s*)?(.+?)(?:\s*(?:으로|로|에|에서)?\s*(?:감|가자|갈래|가요|갑니다|갈게(?:요)?|먹자|ㄱㄱ|고고|콜|확정)?)[.!~ ]*$/;

/** Short replies only: a long sentence is more likely feedback than a place name. */
const MAX_PLACE_REPLY = 24;

export async function parseByRules(raw: string, env: RuleEnv): Promise<ToolCall[] | null> {
  const text = stripSlackMarkup(raw);
  if (!text) return null;
  const lunch = env.context !== "dm";

  // "지수님은 따로 마라탕 먹었대": that person's own visit, never the team's choice
  const away = elsewhere(raw, env.context);
  if (away) {
    const date = /어제/.test(raw) ? "yesterday" : undefined;
    const rest = stripSlackMarkup(away.rest)
      .replace(/(어제|오늘)(은|는)?/g, " ")
      .replace(/따로/g, " ")
      .replace(ELSEWHERE_TAIL, "")
      .replace(/\s+/g, " ")
      .trim();
    if (!rest) {
      // "지수님은 오늘 따로 먹어요": just not joining (today only)
      if (date) return null;
      return [{ name: "skip_today", input: away.who === "me" ? {} : { member: away.who } }];
    }
    const hits = await env.findPlaces(rest);
    const top = hits[0];
    const second = hits[1];
    const confident =
      top && (top.match >= 85 || (top.match >= 60 && (!second || top.match - second.match >= 15)));
    // unsure which place: leave it to the LLM rather than guess
    if (!confident) return null;
    return [
      {
        name: "report_visit",
        input: { place_id: top.id, member: away.who, ...(date ? { date } : {}) },
      },
    ];
  }

  if (lunch) {
    // in a bot mention the leading <@…> is the bot itself
    const addressed = env.context === "mention" ? raw.replace(/^\s*<@[^>]+>\s*/, "") : raw;
    const byMention = OTHER_SKIP_MENTION.exec(addressed);
    if (byMention) return [{ name: "skip_today", input: { member: `<@${byMention[1]}>` } }];
    const byName = OTHER_SKIP_NAME.exec(text);
    if (byName) return [{ name: "skip_today", input: { member: byName[1]!.trim() } }];
  }
  if (lunch && SKIP.test(text)) return [{ name: "skip_today", input: {} }];
  if (lunch && REROLL.test(text)) return [{ name: "reroll_today", input: {} }];

  const ex = lunch ? EXCLUDE_REROLL.exec(text) : null;
  if (ex) {
    const genres = ex[1]!
      .split(/[,\s]+|(?:이랑|하고|랑|과|와)\s*/)
      .map((g) => parseGenre(g.trim()))
      .filter((g): g is Genre => g !== null);
    if (genres.length > 0) return [{ name: "reroll_today", input: { exclude_genres: genres } }];
  }

  const num = NUMBER.exec(text);
  if (num && lunch) {
    const pick = env.candidates[Number(num[1]) - 1];
    return pick ? [{ name: "confirm_choice", input: { place_id: pick.placeId } }] : null;
  }

  if (text.length > MAX_PLACE_REPLY) return null;
  // about a person ("지수님은 …"), not a place name
  if (/(님|씨)\s*(은|는|도|이|가)?\s/.test(text) || /따로/.test(text)) return null;
  const name = PLACE_WRAP.exec(text)?.[1]?.trim();
  if (!name) return null;
  const hits = await env.findPlaces(name);
  const top = hits[0];
  if (!top) return null;
  const second = hits[1];
  // exact/prefix match, or a clear winner among fuzzy matches
  const confident =
    top.match >= 85 || (top.match >= 60 && (!second || top.match - second.match >= 15));
  if (!confident) return null;
  return env.context === "dm"
    ? [{ name: "report_visit", input: { place_id: top.id } }]
    : [{ name: "confirm_choice", input: { place_id: top.id } }];
}

// ── `/jmc time` ──────────────────────────────────────────────────────────────

/** "11:30", "9:05", "11시", "11시 30분", "11시반", "오후 1시", "1시 반"(13:30) → "HH:MM". */
export function parseClock(raw: string): string | null {
  const t = raw.replace(/\s+/g, "");
  let h: number;
  let m = 0;
  const colon = /^(오전|오후)?(\d{1,2}):(\d{2})$/.exec(t);
  const korean = /^(오전|오후)?(\d{1,2})시(?:(\d{1,2})분|반)?$/.exec(t);
  const ampm = colon?.[1] ?? korean?.[1];
  if (colon) {
    h = Number(colon[2]);
    m = Number(colon[3]);
  } else if (korean) {
    h = Number(korean[2]);
    m = t.endsWith("반") ? 30 : Number(korean[3] ?? 0);
  } else return null;
  if (ampm === "오후" && h < 12) h += 12;
  // lunch context: "1시 반" means 13:30, not 01:30
  if (!ampm && h >= 1 && h <= 6) h += 12;
  if (ampm === "오전" && h === 12) h = 0;
  if (h > 23 || m > 59) return null;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

/** "+90", "90분", "1시간", "1시간 30분 뒤", "1시간반", "+1h30m" → minutes. */
export function parseDelay(raw: string): number | null {
  const t = raw
    .replace(/\s+/g, "")
    .replace(/^\+/, "")
    .replace(/(뒤|후)$/, "");
  if (/^\d+$/.test(t)) return Number(t);
  const m = /^(?:(\d+)(?:시간|h))?(반|(\d+)(?:분|m))?$/.exec(t);
  if (!m || (!m[1] && !m[2])) return null;
  return Number(m[1] ?? 0) * 60 + (m[2] === "반" ? 30 : Number(m[3] ?? 0));
}

export type TimeCommand =
  | { kind: "show" }
  | { kind: "set"; patch: Record<string, unknown> }
  | { kind: "error"; message: string };

const TIME_USAGE =
  "예: `/jmc time 11:30` (점심 안내) · `/jmc time 후기 13:30` · `/jmc time 후기 2시간 뒤` · `/jmc time 후기 기본` (점심 1시간 30분 뒤)";

/**
 * `/jmc time [점심|lunch] <시각>` and `/jmc time 후기|feedback <시각|간격|기본>`.
 * A feedback time with "뒤/후/+" or a bare duration is a delay after lunch; otherwise a fixed time.
 */
export function parseTimeCommand(arg: string): TimeCommand {
  const text = arg.trim();
  if (!text) return { kind: "show" };
  const fb = /^(후기|피드백|feedback)\s*(.*)$/i.exec(text);
  if (fb) {
    const v = fb[2]!.trim();
    if (!v) return { kind: "error", message: TIME_USAGE };
    if (/^(기본|default|auto|reset)$/i.test(v))
      return { kind: "set", patch: { feedbackTime: null, feedbackDelayMinutes: 90 } };
    // "2시간", "90분", "+90", "1시간 반 뒤" are delays; "13:30", "1시 반", "오후 2시" are times
    const relative = /^\+|(뒤|후)$|시간|^\d+\s*(분|m|h)?$/.test(v);
    const delay = relative ? parseDelay(v) : null;
    if (delay !== null) {
      if (delay < 10 || delay > 720)
        return { kind: "error", message: "간격은 10분에서 12시간 사이로 정해 주세요." };
      return { kind: "set", patch: { feedbackTime: null, feedbackDelayMinutes: delay } };
    }
    const at = parseClock(v);
    if (at) return { kind: "set", patch: { feedbackTime: at } };
    return { kind: "error", message: `시각을 알아듣지 못했어요: ${v}\n${TIME_USAGE}` };
  }
  const v = text.replace(/^(점심|안내|lunch)\s*/i, "");
  const at = parseClock(v);
  if (at) return { kind: "set", patch: { lunchTime: at } };
  return { kind: "error", message: `시각을 알아듣지 못했어요: ${v}\n${TIME_USAGE}` };
}

// ── replies to the feedback question ─────────────────────────────────────────

/** "안 먹었어", "따로 먹음", "패스" in reply to the feedback question. */
export const DECLINE_FEEDBACK =
  /^(?:.{0,10})(안\s*(먹|갔|감)|못\s*(먹|갔)|따로\s*(먹|감|갔)|패스|스킵|건너뛸|안\s*할래|노\s*코멘트)/;

const ASPECT_WORDS: [RegExp, string][] = [
  [/맛없|별로|그저\s*그|그냥\s*그|맛이\s*없/, "bland"],
  [/짰|짜더|짜요|짜서|짜고|짠\s*편/, "salty"],
  [/(?<!없|없었|별로)(맛있|맛나|맛났|존맛|최고)/, "tasty"],
  [/비쌌|비싸/, "pricey"],
  [/(?<!비)싸(?:서|고|요|더|다|네)|저렴|가성비/, "cheap"],
  [/양\s*(?:이|은)?\s*(?:많|푸짐)|푸짐|배불/, "big-portion"],
  [/양\s*(?:이|은)?\s*(?:적|부족)/, "small-portion"],
  [/웨이팅|기다렸|기다림|줄\s*(?:이|이\s*)?길|오래\s*걸/, "waiting"],
  [/바로\s*(?:들어|입장|앉)/, "no-wait"],
  [/시끄/, "noisy"],
  [/분위기\s*(?:가|는)?\s*좋/, "cozy"],
  [/더럽|지저분|위생/, "dirty"],
  [/멀었|멀더|멀어서|너무\s*멀/, "far"],
];

/**
 * A reply that is a rating and nothing else: "4점", "별 4개", "4/5", "4", "★★★★☆". Anything more
 * ("4점인데 짰어요") is null, so reviews with content still reach the LLM.
 */
export function ratingOnly(text: string): number | null {
  const n = /^별?\s*([1-5])\s*(?:점|개|\/\s*5)?\s*(?:이에요|예요|요|이요)?[.!~ ]*$/.exec(
    text.trim(),
  );
  if (n) return Number(n[1]);
  const stars = /^((?:★|⭐️?){1,5})☆*[.!~ ]*$/u.exec(text.trim());
  return stars ? stars[1]!.match(/★|⭐/gu)!.length : null;
}

/** Rating and tags from a free-text review, without an LLM. The text itself is kept as the note. */
export function feedbackFromText(raw: string): { rating?: number; tags: string[] } {
  const text = stripSlackMarkup(raw);
  const r =
    /([1-5])\s*점/.exec(text) ??
    /별\s*([1-5])\s*개?/.exec(text) ??
    /([1-5])\s*\/\s*5/.exec(text) ??
    /^\s*([1-5])\s*$/.exec(text);
  const stars = /★{1,5}/.exec(text)?.[0].length;
  const rating = r ? Number(r[1]) : stars;
  const tags: string[] = [];
  for (const [re, tag] of ASPECT_WORDS) if (re.test(text) && !tags.includes(tag)) tags.push(tag);
  // keep a single taste verdict ("맛있긴 한데 별로" reads as negative)
  if (tags.includes("bland") && tags.includes("tasty")) tags.splice(tags.indexOf("tasty"), 1);
  return { ...(rating ? { rating } : {}), tags };
}
