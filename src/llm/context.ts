import type { Team } from "../store/schema";
import type { ToolContext, ToolRegistry } from "../tools";

/**
 * Context given to the LLM so it never has to guess a place (DESIGN.md 6.3): today's card,
 * recent team visits, and places whose names resemble words in the message.
 */
export async function buildLlmContext(
  registry: ToolRegistry,
  ctx: ToolContext,
  team: Team,
  text: string,
): Promise<string> {
  const read = async (name: string, input: unknown): Promise<any> => {
    try {
      const r = await registry.invoke(name, input, ctx);
      return r.status === "ok" ? r.result : null;
    } catch {
      return null;
    }
  };
  const t = await read("get_today", {});
  const lines = [`오늘: ${t?.date ?? ""} (${team.timezone})`, `보낸 사람: ${ctx.actor.name}`];
  if (t?.candidates?.length)
    lines.push(
      `오늘의 후보: ${t.candidates.map((c: any, i: number) => `${i + 1}) ${c.place.name} [${c.place.id}]`).join(", ")}`,
    );
  if (t?.confirmed) lines.push(`오늘 확정: ${t.confirmed.place.name} [${t.confirmed.place.id}]`);
  const hist = await read("get_history", { scope: "team", period: "month" });
  if (hist?.visits?.length)
    lines.push(
      `최근 팀 방문: ${hist.visits
        .slice(0, 8)
        .map((v: any) => `${v.date} ${v.name} [${v.placeId}]`)
        .join(", ")}`,
    );
  const words = [...new Set(text.split(/[\s,.!?~]+/).filter((w) => w.length >= 2))].slice(0, 6);
  const hits = new Map<string, string>();
  for (const w of words) {
    const found = (await read("search_places", { query: w, limit: 5 })) ?? [];
    for (const h of found) if (h.match >= 55) hits.set(h.id, h.name);
  }
  if (hits.size)
    lines.push(
      `메시지와 비슷한 지점: ${[...hits]
        .slice(0, 8)
        .map(([id, name]) => `${name} [${id}]`)
        .join(", ")}`,
    );
  return lines.join("\n");
}
