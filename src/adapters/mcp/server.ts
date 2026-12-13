import { createServer, type Server as HttpServer, type IncomingMessage } from "node:http";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import {
  CallToolRequestSchema,
  type CallToolResult,
  ListToolsRequestSchema,
  type Tool,
} from "@modelcontextprotocol/sdk/types.js";
import { cleanSchema } from "../../llm/backend";
import type { MapProvider } from "../../providers/map/types";
import { actorOf } from "../../services/admin";
import { verifyToken } from "../../services/tokens";
import type { DB } from "../../store/db";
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
- 알림은 Slack이 보내요. 대화를 시작하면 get_today로 오늘 카드와 확정 여부를 확인하세요.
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
    return {
      content: [
        {
          type: "text",
          text: `${summary ? `${summary}\n\n` : ""}${JSON.stringify({ result, event_id: r.eventId ?? null })}`,
        },
      ],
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

/** `jmc mcp --server <url> --token <t>`: a local stdio server that forwards to a remote JMC. */
export async function serveStdioProxy(url: string, token: string): Promise<void> {
  const client = new Client({ name: "jmc-stdio-proxy", version: VERSION });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(url), {
      requestInit: { headers: { authorization: `Bearer ${token}` } },
    }),
  );
  const server = new Server(
    { name: "jmc", version: VERSION },
    { capabilities: { tools: {} }, instructions: client.getInstructions() ?? INSTRUCTIONS },
  );
  server.setRequestHandler(ListToolsRequestSchema, async () => client.listTools());
  server.setRequestHandler(
    CallToolRequestSchema,
    async (req) => (await client.callTool(req.params)) as CallToolResult,
  );
  await server.connect(new StdioServerTransport());
}

// ── Streamable HTTP (remote MCP) ─────────────────────────────────────────────

export interface McpHttpOptions {
  db: DB;
  registry: ToolRegistry;
  map?: MapProvider | null;
  port: number;
  host: string;
  log?: (msg: string) => void;
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const raw = Buffer.concat(chunks).toString("utf8");
  return raw ? JSON.parse(raw) : undefined;
}

/**
 * Stateless Streamable HTTP at `/mcp`: every POST is authenticated with `Authorization: Bearer <token>`
 * and handled by a fresh server bound to that token's member.
 */
export function startMcpHttp(o: McpHttpOptions): Promise<HttpServer> {
  const log = o.log ?? console.log;
  const http = createServer(async (req, res) => {
    const path = new URL(req.url ?? "/", "http://x").pathname;
    if (path === "/healthz") {
      res.writeHead(200, { "content-type": "text/plain" }).end("ok");
      return;
    }
    if (path !== "/mcp") {
      res.writeHead(404).end();
      return;
    }
    if (req.method !== "POST") {
      res.writeHead(405, { allow: "POST" }).end();
      return;
    }
    const bearer = /^Bearer\s+(.+)$/i.exec(req.headers.authorization ?? "")?.[1]?.trim();
    const who = bearer ? verifyToken(o.db, bearer) : null;
    if (!who) {
      res.writeHead(401, { "content-type": "application/json", "www-authenticate": "Bearer" }).end(
        JSON.stringify({
          jsonrpc: "2.0",
          error: {
            code: -32001,
            message: "유효한 JMC 토큰이 필요해요 (Authorization: Bearer jmc_…).",
          },
          id: null,
        }),
      );
      return;
    }
    try {
      const body = await readBody(req);
      const server = createMcpServer(o.registry, () => ({
        db: o.db,
        actor: actorOf(who.member),
        now: new Date(),
        source: "mcp",
        map: o.map ?? null,
      }));
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });
      res.on("close", () => {
        void transport.close();
        void server.close();
      });
      await server.connect(transport);
      await transport.handleRequest(req, res, body);
    } catch (e) {
      log(`[mcp] 요청 실패: ${(e as Error).message}`);
      if (!res.headersSent)
        res.writeHead(400, { "content-type": "application/json" }).end(
          JSON.stringify({
            jsonrpc: "2.0",
            error: { code: -32700, message: "잘못된 요청이에요." },
            id: null,
          }),
        );
    }
  });
  return new Promise((resolve, reject) => {
    http.once("error", reject);
    http.listen(o.port, o.host, () => resolve(http));
  });
}
