import { confirmDone, toolResults } from "../messages/tools";

/** Tool result → text, shared by the CLI, Slack and MCP. The wording is in src/messages/tools.ts. */

export { scheduleLine } from "../messages/tools";
export { strWidth, table } from "./table";

type Any = any;

export function formatResult(tool: string, result: unknown): string {
  if (tool === "confirm") {
    const r = result as Any;
    return toolResults[r.tool]?.(r.result) ?? confirmDone(r.summary);
  }
  const f = toolResults[tool];
  return f ? f(result) : JSON.stringify(result, null, 2);
}
