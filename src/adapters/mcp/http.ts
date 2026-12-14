import type { Server as HttpServer } from "node:http";
import { requireBearerAuth } from "@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js";
import type { OAuthTokenVerifier } from "@modelcontextprotocol/sdk/server/auth/provider.js";
import {
  getOAuthProtectedResourceMetadataUrl,
  mcpAuthRouter,
} from "@modelcontextprotocol/sdk/server/auth/router.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { eq } from "drizzle-orm";
import express, { type NextFunction, type Request, type Response } from "express";
import { parsePublicUrl } from "../../keys";
import type { MapProvider } from "../../providers/map/types";
import { actorOf } from "../../services/admin";
import type { DB } from "../../store/db";
import { members } from "../../store/schema";
import type { ToolRegistry } from "../../tools";

export { parsePublicUrl };

import type { Log } from "../../logger";
import { mcp as W } from "../../messages/mcp";
import { JmcOAuthProvider, personalTokenVerifier, type SlackSignIn } from "./oauth";
import { createMcpServer } from "./server";

/**
 * Remote MCP over Streamable HTTP (DESIGN.md 8.4). `/mcp` accepts personal tokens, and with a
 * public URL also OAuth access tokens from claude.ai / ChatGPT connectors (8.3).
 */

export interface McpHttpOptions {
  db: DB;
  registry: ToolRegistry;
  map?: MapProvider | null;
  port: number;
  host: string;
  /** e.g. https://jmc.example.com. Turns on OAuth; must be the address clients reach. */
  publicUrl?: string | null;
  /** Hosts connectors may redirect to (server.oauth_redirect_hosts); default: Claude, ChatGPT, local. */
  redirectHosts?: string[] | "*";
  /** "Slack으로 로그인" on the sign-in page, with the Slack app's OAuth credentials. */
  slackSignIn?: SlackSignIn | null;
  log?: Log;
}

/** A small per-IP limit for the sign-in form (login codes are short). */
function limiter(max: number, windowMs: number) {
  const hits = new Map<string, { n: number; reset: number }>();
  return (req: Request, res: Response, next: NextFunction) => {
    const key = req.ip ?? "?";
    const now = Date.now();
    const h = hits.get(key);
    if (!h || h.reset < now) hits.set(key, { n: 1, reset: now + windowMs });
    else if (++h.n > max) {
      res.status(429).type("text").send(W.tooManyAttempts);
      return;
    }
    next();
  };
}

export function createMcpApp(o: Omit<McpHttpOptions, "port" | "host">): express.Express {
  const log: Log = o.log ?? ((msg) => console.log(msg));
  const app = express();
  app.disable("x-powered-by");
  // behind a tunnel or reverse proxy on the same machine or network
  app.set("trust proxy", "loopback, linklocal, uniquelocal");
  app.get("/healthz", (_req, res) => {
    res.type("text").send("ok");
  });

  let verifier: OAuthTokenVerifier = personalTokenVerifier(o.db);
  let resourceMetadataUrl: string | undefined;
  if (o.publicUrl) {
    const base = parsePublicUrl(o.publicUrl);
    const resource = new URL("/mcp", base);
    const provider = new JmcOAuthProvider(o.db, resource, {
      redirectHosts: o.redirectHosts,
      slack: o.slackSignIn,
    });
    const resourceMeta = {
      resource: resource.href,
      authorization_servers: [base.href],
      scopes_supported: ["jmc"],
      resource_name: W.resourceName,
    };
    // some clients look for the resource metadata at the root as well
    app.get("/.well-known/oauth-protected-resource", (_req, res) => {
      res.json(resourceMeta);
    });
    app.use(
      mcpAuthRouter({
        provider,
        issuerUrl: base,
        resourceServerUrl: resource,
        scopesSupported: ["jmc"],
        resourceName: resourceMeta.resource_name,
      }),
    );
    app.post(
      "/oauth/login",
      limiter(20, 10 * 60_000),
      express.urlencoded({ extended: false }),
      (req, res) => {
        provider.handleLogin(req, res).catch((e: Error) => {
          log(`[oauth] 로그인 처리 실패: ${e.message}`, "error");
          if (!res.headersSent) res.status(500).type("text").send(W.somethingWrong);
        });
      },
    );
    const signInLimit = limiter(20, 10 * 60_000);
    const handle =
      (fn: (req: Request, res: Response) => Promise<void>) => (req: Request, res: Response) => {
        fn(req, res).catch((e: Error) => {
          log(`[oauth] Slack 로그인 처리 실패: ${e.message}`, "error");
          if (!res.headersSent) res.status(500).type("text").send(W.somethingWrong);
        });
      };
    app.get(
      "/oauth/slack",
      signInLimit,
      handle((q, r) => provider.startSlack(q, r)),
    );
    app.get(
      "/oauth/slack/callback",
      signInLimit,
      handle((q, r) => provider.slackCallback(q, r)),
    );
    verifier = provider;
    resourceMetadataUrl = getOAuthProtectedResourceMetadataUrl(resource);
  }

  app.all("/mcp", requireBearerAuth({ verifier, resourceMetadataUrl }));
  app.post("/mcp", express.json({ limit: "1mb" }), async (req, res) => {
    const memberId = String(req.auth?.extra?.memberId ?? "");
    const member = o.db.select().from(members).where(eq(members.id, memberId)).get();
    if (!member || member.deactivatedAt) {
      res
        .status(401)
        .json({ error: "invalid_token", error_description: "Member is no longer active" });
      return;
    }
    try {
      const server = createMcpServer(o.registry, () => ({
        db: o.db,
        actor: actorOf(member),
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
      await transport.handleRequest(req, res, req.body);
    } catch (e) {
      log(`[mcp] 요청 실패: ${(e as Error).message}`, "error");
      if (!res.headersSent)
        res
          .status(500)
          .json({ jsonrpc: "2.0", error: { code: -32603, message: W.serverError }, id: null });
    }
  });
  // stateless: no SSE stream (GET) and no sessions to delete (DELETE)
  app.all("/mcp", (_req, res) => {
    res.status(405).set("allow", "POST").end();
  });
  app.use((_req, res) => {
    res.status(404).end();
  });
  return app;
}

export function startMcpHttp(o: McpHttpOptions): Promise<HttpServer> {
  const app = createMcpApp(o);
  return new Promise((resolve, reject) => {
    const http = app.listen(o.port, o.host, (err?: Error) => (err ? reject(err) : resolve(http)));
    http.once("error", reject);
  });
}
