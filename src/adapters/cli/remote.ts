import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { InvokeResult } from "../../tools";
import { isAuthError, VERSION } from "../mcp/server";

/**
 * The CLI's remote mode (DESIGN.md 9.1): tool commands go to a JMC server's `/mcp` as the member
 * the token belongs to, instead of to a local database.
 */

export class RemoteError extends Error {}

/** "https://jmc.example.com" or ".../mcp" → the MCP endpoint. */
export function mcpEndpoint(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new RemoteError(`서버 주소가 URL이 아니에요: ${raw}`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:")
    throw new RemoteError(`서버 주소는 http(s)여야 해요: ${raw}`);
  if (url.pathname === "/" || url.pathname === "") url.pathname = "/mcp";
  return url;
}

export interface RemoteInvoker {
  url: URL;
  invoke(tool: string, input: Record<string, unknown>): Promise<InvokeResult>;
  close(): Promise<void>;
}

export function remoteInvoker(server: string, token: string): RemoteInvoker {
  const url = mcpEndpoint(server);
  let client: Client | null = null;

  const failure = (e: unknown) =>
    new RemoteError(
      isAuthError(e)
        ? "JMC 서버가 토큰을 거부했어요. 만료되었거나 폐기되었을 수 있어요. Slack `/jmc token`이나 서버의 `jmc token issue`로 새로 받으세요."
        : `JMC 서버(${url.origin})에 연결할 수 없어요: ${(e as Error).message}`,
    );

  async function connect(): Promise<Client> {
    if (client) return client;
    const c = new Client({ name: "jmc-cli", version: VERSION });
    try {
      await c.connect(
        new StreamableHTTPClientTransport(url, {
          requestInit: { headers: { authorization: `Bearer ${token}` } },
        }),
      );
    } catch (e) {
      throw failure(e);
    }
    client = c;
    return c;
  }

  return {
    url,
    async invoke(tool, input) {
      const c = await connect();
      let r: CallToolResult;
      try {
        r = (await c.callTool({ name: tool, arguments: input })) as CallToolResult;
      } catch (e) {
        throw failure(e);
      }
      const text = r.content
        .map((p) => (p.type === "text" ? p.text : ""))
        .join("\n")
        .trim();
      if (r.isError) throw new RemoteError(text || "서버에서 실패했어요.");
      const s = r.structuredContent as Record<string, any> | undefined;
      if (!s)
        throw new RemoteError("서버가 너무 오래된 버전이에요. 서버의 JMC를 업데이트해 주세요.");
      if (s.requires_confirmation)
        return {
          status: "needs_confirmation",
          token: String(s.token),
          summary: String(s.summary),
          expiresAt: String(s.expires_at),
        };
      // a local `confirm` returns { tool, result }; keep that shape
      const result = tool === "confirm" ? { tool: s.tool, result: s.result } : s.result;
      return { status: "ok", result, ...(s.event_id != null ? { eventId: s.event_id } : {}) };
    },
    async close() {
      await client?.close().catch(() => {});
      client = null;
    },
  };
}
