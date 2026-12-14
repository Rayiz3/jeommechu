import { cleanSchema, type LlmBackend } from "./backend";
import type { Llm } from "./provider";
import type { ToolCall } from "./rules";

/**
 * Turns a message into tool calls (DESIGN.md 6.1). The LLM only translates: the caller validates
 * and runs the calls through the registry.
 * - one stage: a single tool-use call (cloud models)
 * - two stages: route to at most 3 tools, then fill each tool's schema with constrained JSON
 *   (small local models do much better with one small schema at a time)
 */

export interface ToolSchema {
  name: string;
  description: string;
  inputSchema: unknown;
}

export interface ParseResult {
  calls: ToolCall[];
  /** Model text when it called no tool (a question back, or "I can't do that"). */
  text: string;
  stages: 1 | 2;
}

const RULES = `- 지점은 맥락에 주어진 ID 중에서만 고른다. 확실하지 않으면 search_places를 쓴다.
- 피드백의 측면(aspect)과 긍정/부정(polarity)을 정확히 나누고, 원문 표현은 note에 짧게 남긴다.
- 날짜는 today, yesterday 또는 YYYY-MM-DD로 쓴다.`;

export const SYSTEM_ONE_STAGE = `너는 팀 점심 추천 봇 JMC의 메시지 해석기다.
사용자 메시지를 주어진 도구 호출로 바꾸기만 한다. 직접 계산하거나 결과를 지어내지 않는다.
${RULES}
- 한 메시지에 의도가 여럿이면 도구를 여러 번 호출한다.
- 해당하는 도구가 없거나 무엇을 원하는지 모르면 도구를 부르지 말고 한국어 한 문장으로 되묻는다.`;

export const SYSTEM_ROUTE = `너는 팀 점심 추천 봇 JMC의 라우터다.
메시지를 처리하는 데 필요한 도구 이름을 순서대로 고른다(최대 3개). 맞는 도구가 없으면 빈 배열과 함께 reply에 한국어 한 문장으로 되묻는다.`;

export const SYSTEM_EXTRACT = `너는 팀 점심 추천 봇 JMC의 입력 추출기다.
메시지와 맥락에서 주어진 도구의 입력만 JSON으로 채운다. 모르는 선택 항목은 비운다.
${RULES}`;

const firstSentence = (s: string) => s.split(/(?<=\.)\s/)[0] ?? s;

const userPrompt = (context: string, text: string) => `[맥락]\n${context}\n\n[메시지]\n${text}`;

export async function parseOneStage(
  backend: LlmBackend,
  o: { text: string; context: string; tools: ToolSchema[]; signal?: AbortSignal },
): Promise<ParseResult> {
  const r = await backend.toolCall({
    system: SYSTEM_ONE_STAGE,
    prompt: userPrompt(o.context, o.text),
    tools: o.tools,
    signal: o.signal,
  });
  return { ...r, stages: 1 };
}

export async function parseTwoStage(
  backend: LlmBackend,
  o: { text: string; context: string; tools: ToolSchema[]; signal?: AbortSignal },
): Promise<ParseResult> {
  const names = o.tools.map((t) => t.name);
  const route = (await backend.json({
    system: SYSTEM_ROUTE,
    prompt: `[도구]\n${o.tools.map((t) => `- ${t.name}: ${firstSentence(t.description)}`).join("\n")}\n\n${userPrompt(o.context, o.text)}`,
    schema: {
      type: "object",
      properties: {
        tools: { type: "array", items: { type: "string", enum: names }, maxItems: 3 },
        reply: { type: "string" },
      },
      required: ["tools"],
    },
    signal: o.signal,
  })) as { tools?: unknown; reply?: unknown };

  const picked = (Array.isArray(route.tools) ? route.tools : [])
    .filter((n): n is string => typeof n === "string" && names.includes(n))
    .filter((n, i, a) => a.indexOf(n) === i)
    .slice(0, 3);
  if (picked.length === 0)
    return {
      calls: [],
      text: typeof route.reply === "string" ? route.reply.trim() : "",
      stages: 2,
    };

  const calls: ToolCall[] = [];
  for (const name of picked) {
    const t = o.tools.find((x) => x.name === name)!;
    const input = await backend.json({
      system: SYSTEM_EXTRACT,
      prompt: `[도구] ${t.name}: ${t.description}\n\n${userPrompt(o.context, o.text)}`,
      schema: cleanSchema(t.inputSchema),
      signal: o.signal,
    });
    calls.push({ name, input: (input ?? {}) as Record<string, unknown> });
  }
  return { calls, text: "", stages: 2 };
}

export function parseWithLlm(
  llm: Llm,
  o: { text: string; context: string; tools: ToolSchema[]; signal?: AbortSignal },
): Promise<ParseResult> {
  return llm.twoStage ? parseTwoStage(llm.backend, o) : parseOneStage(llm.backend, o);
}

/** Tools offered per conversation context (DESIGN.md 6.4). `confirm` is never offered to the LLM. */
export const CONTEXT_TOOLS: Record<"card" | "dm" | "mention", string[] | "all"> = {
  card: [
    "confirm_choice",
    "reroll_today",
    "skip_today",
    "report_visit",
    "search_places",
    "add_place",
    "get_today",
  ],
  dm: [
    "report_visit",
    "skip_today",
    "submit_feedback",
    "decline_feedback",
    "get_pending_feedback",
    "search_places",
    "undo",
    "get_today",
    "get_history",
    "update_settings",
    "get_settings",
  ],
  mention: "all",
};

export function toolsFor(context: keyof typeof CONTEXT_TOOLS, all: ToolSchema[]): ToolSchema[] {
  const allow = CONTEXT_TOOLS[context];
  return all.filter((t) => t.name !== "confirm" && (allow === "all" || allow.includes(t.name)));
}
