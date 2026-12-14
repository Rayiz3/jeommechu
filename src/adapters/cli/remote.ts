import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { cli } from "../../messages/cli";
import type { InvokeResult } from "../../tools";
import { isAuthError, VERSION } from "../mcp/server";

const R = cli.remote;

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
    throw new RemoteError(R.badUrl(raw));
  }
  if (url.protocol !== "https:" && url.protocol !== "http:")
    throw new RemoteError(R.badProtocol(raw));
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
      isAuthError(e) ? R.tokenRejected : R.unreachable(url.origin, (e as Error).message),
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
      if (r.isError) throw new RemoteError(text || R.failed);
      const s = r.structuredContent as Record<string, any> | undefined;
      if (!s) throw new RemoteError(R.tooOld);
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
