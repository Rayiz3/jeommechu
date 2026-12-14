import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  type CallToolResult,
  ListToolsRequestSchema,
  McpError,
  type Tool,
} from "@modelcontextprotocol/sdk/types.js";
import { cleanSchema } from "../../llm/backend";
import { type ToolContext, ToolError, type ToolRegistry } from "../../tools";
import { formatResult } from "../format";

/**
 * MCP adapter (DESIGN.md 8). The registry's tools, schemas and confirmation rules are exposed as-is;
 * the calling member comes from the transport (local config, or a bearer token), never a parameter.
 */

export const VERSION = "0.1.0";

export const INSTRUCTIONS = `JMC는 팀 점심 메뉴 추천 도구예요.
- 지점 ID가 필요한 도구는 먼저 search_places나 get_today로 ID를 찾으세요. 이름을 ID처럼 넘기지 마세요.
- requires_confirmation이 오면 summary를 사용자에게 보여주고, 사용자가 동의했을 때만 confirm(token)을 호출하세요.
- 피드백은 submit_feedback: 평점 1~5와 측면(aspects: taste, price, portion, wait, distance, ambience, hygiene; polarity 1 좋음 / -1 나쁨)으로 나눠 주세요. price는 '비쌌다' 같은 지점 사실이에요.
- 알림은 Slack이 보내요. 대화를 시작하면 get_today로 오늘 카드와 확정 여부를 확인하세요. 사용자가 점심이나 후기 이야기를 꺼내면 myPendingFeedback을 참고해 submit_feedback(안 갔으면 decline_feedback)으로 남기세요. 답하지 않은 후기를 먼저 묻거나 재촉하지 마세요.
- 사용자에게는 한국어로 답하세요.`;

export function toolList(registry: ToolRegistry): Tool[] {
  return registry.list().map((t) => ({
    name: t.name,
    description: t.description,
    inputSchema: cleanSchema(
      registry.schemas().find((s) => s.name === t.name)!.inputSchema,
    ) as Tool["inputSchema"],
    annotations: {
      readOnlyHint: t.effect === "read",
      destructiveHint: t.effect === "destructive",
      openWorldHint: t.name === "search_map" || t.name === "import_places",
    },
  }));
}

/** Runs one tool call and renders it for an agent: a Korean summary plus the JSON result. */
export async function callTool(
  registry: ToolRegistry,
  ctx: ToolContext,
  name: string,
  args: unknown,
): Promise<CallToolResult> {
  try {
    const r = await registry.invoke(name, args ?? {}, ctx);
    if (r.status === "needs_confirmation") {
      const payload = {
        requires_confirmation: true,
        token: r.token,
        summary: r.summary,
        expires_at: r.expiresAt,
      };
      return {
        content: [
          {
            type: "text",
            text: `확인이 필요해요: ${r.summary}\n사용자에게 물어보고, 동의하면 confirm 도구를 token과 함께 호출하세요.\n${JSON.stringify(payload)}`,
          },
        ],
        structuredContent: payload,
      };
    }
    const tool = name === "confirm" ? ((r.result as any)?.tool ?? name) : name;
    const result = name === "confirm" ? (r.result as any)?.result : r.result;
    let summary: string;
    try {
      summary = formatResult(tool, result);
    } catch {
      summary = "";
    }
    const payload = { tool, result, event_id: r.eventId ?? null };
    return {
      content: [
        {
          type: "text",
          text: `${summary ? `${summary}\n\n` : ""}${JSON.stringify({ result, event_id: payload.event_id })}`,
        },
      ],
      // machine-readable copy for programs (the CLI's remote mode)
      structuredContent: payload,
    };
  } catch (e) {
    const message =
      e instanceof ToolError ? e.message : `처리하다 문제가 생겼어요: ${(e as Error).message}`;
    return { content: [{ type: "text", text: message }], isError: true };
  }
}

export function createMcpServer(registry: ToolRegistry, getCtx: () => ToolContext): Server {
  const server = new Server(
    { name: "jmc", version: VERSION },
    { capabilities: { tools: {} }, instructions: INSTRUCTIONS },
  );
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: toolList(registry) }));
  server.setRequestHandler(CallToolRequestSchema, async (req) =>
    callTool(registry, { ...getCtx(), now: new Date() }, req.params.name, req.params.arguments),
  );
  return server;
}

/** `jmc mcp`: stdio against the local database, as the configured member. */
export async function serveStdio(registry: ToolRegistry, getCtx: () => ToolContext): Promise<void> {
  await createMcpServer(registry, getCtx).connect(new StdioServerTransport());
}

export interface ProxyOptions {
  url: string;
  token: string;
  /** Local registry: its tool list stands in while the server is unreachable. */
  registry: ToolRegistry;
  retryDelayMs?: number;
  log?: (msg: string) => void;
}

export const isAuthError = (e: unknown) =>
  (e as { code?: unknown })?.code === 401 ||
  /\b401\b|unauthori[sz]ed|invalid_token/i.test(String((e as Error)?.message));

/**
 * The stdio proxy behind `jmc mcp --server <url> --token <t>`. It connects lazily and reconnects on
 * every failure, so the agent keeps working across server restarts without restarting the client.
 */
export function createMcpProxy(o: ProxyOptions): Server & { closeRemote(): Promise<void> } {
  const target = new URL(o.url);
  const log = o.log ?? ((m: string) => process.stderr.write(`[jmc] ${m}\n`));
  let client: Client | null = null;

  async function remote(): Promise<Client> {
    if (client) return client;
    const c = new Client({ name: "jmc-stdio-proxy", version: VERSION });
    await c.connect(
      new StreamableHTTPClientTransport(target, {
        requestInit: { headers: { authorization: `Bearer ${o.token}` } },
      }),
    );
    client = c;
    return c;
  }

  async function drop(): Promise<void> {
    const c = client;
    client = null;
    await c?.close().catch(() => {});
  }

  /** One retry with a fresh connection; protocol errors from a live server are not retried. */
  async function withRemote<T>(fn: (c: Client) => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await fn(await remote());
      } catch (e) {
        if (e instanceof McpError) throw e;
        await drop();
        if (attempt >= 1 || isAuthError(e)) throw e;
        await new Promise((r) => setTimeout(r, o.retryDelayMs ?? 500));
      }
    }
  }

  const unreachable = (e: unknown) =>
    isAuthError(e)
      ? "JMC 서버가 토큰을 거부했어요. 만료되었거나 폐기되었을 수 있어요. `jmc token issue`나 Slack `/jmc token`으로 새로 받으세요."
      : `JMC 서버(${target.origin})에 연결할 수 없어요. 서버 기기가 켜져 있고 \`jmc serve --mcp-http\`가 실행 중인지 확인하세요. 서버가 다시 켜지면 그대로 이어서 쓸 수 있어요.`;

  const server = new Server(
    { name: "jmc", version: VERSION },
    { capabilities: { tools: {} }, instructions: INSTRUCTIONS },
  );
  server.setRequestHandler(ListToolsRequestSchema, async () => {
    try {
      return await withRemote((c) => c.listTools());
    } catch (e) {
      log(`도구 목록을 서버에서 받지 못해 로컬 목록을 써요: ${(e as Error).message}`);
      return { tools: toolList(o.registry) };
    }
  });
  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    try {
      return (await withRemote((c) => c.callTool(req.params))) as CallToolResult;
    } catch (e) {
      if (e instanceof McpError)
        return { content: [{ type: "text", text: e.message }], isError: true };
      log(`호출 실패 (${req.params.name}): ${(e as Error).message}`);
      return { content: [{ type: "text", text: unreachable(e) }], isError: true };
    }
  });
  return Object.assign(server, { closeRemote: drop });
}

export async function serveStdioProxy(o: ProxyOptions): Promise<void> {
  await createMcpProxy(o).connect(new StdioServerTransport());
}
