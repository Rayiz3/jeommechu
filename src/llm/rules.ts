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
  /^(오늘\s*)?(패스|pass|도시락|안\s*먹(어|음|을래|어요)?|따로(\s*먹(어|음|을게))?|저는?\s*빠질게(요)?)[.!~ ]*$/i;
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
