import { createHash, randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createMcpApp, parsePublicUrl } from "../src/adapters/mcp/http";
import { createTeam } from "../src/services/admin";
import { insertMember, setMemberActive } from "../src/services/members";
import { createLoginCode, signIn } from "../src/services/oauth";
import { issueToken, listTokens } from "../src/services/tokens";
import { type DB, openDb } from "../src/store/db";
import { type Member, members } from "../src/store/schema";
import { createRegistry } from "../src/tools";

const registry = createRegistry();
const REDIRECT = "https://claude.ai/api/mcp/auth_callback";
let db: DB;
let jisu: Member;
let http: Server;
let base: string;

beforeEach(async () => {
  db = openDb(":memory:");
  const team = createTeam(db, "lunch");
  insertMember(db, team.id, { name: "민수", role: "admin" });
  jisu = insertMember(db, team.id, { name: "지수" });
  http = createServer();
  await new Promise<void>((r) => http.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
  http.on("request", createMcpApp({ db, registry, publicUrl: base, log: () => {} }));
});
afterEach(() => new Promise<void>((r) => http.close(() => r())));

const form = (o: Record<string, string>) => ({
  method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams(o).toString(),
  redirect: "manual" as const,
});

async function register(): Promise<string> {
  const res = await fetch(`${base}/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      client_name: "Claude",
      redirect_uris: [REDIRECT],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
    }),
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as any).client_id;
}

/** Runs the browser part: authorize page → sign in with a login code → redirect with a code. */
async function authorize(clientId: string, member: Member = jisu) {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const q = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: REDIRECT,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state: "st8",
    scope: "jmc",
    resource: `${base}/mcp`,
  });
  const page = await fetch(`${base}/authorize?${q}`);
  expect(page.status).toBe(200);
  const html = await page.text();
  const request = /name="request" value="([^"]+)"/.exec(html)![1]!;
  const { code } = createLoginCode(db, member);
  const res = await fetch(
    `${base}/oauth/login`,
    form({ request, code: code.toLowerCase().replace("-", "") }),
  );
  expect(res.status).toBe(302);
  const loc = new URL(res.headers.get("location")!);
  return { html, request, verifier, loc };
}

async function token(o: Record<string, string>) {
  const res = await fetch(`${base}/token`, form(o));
  return { status: res.status, body: (await res.json()) as any };
}

async function exchange(clientId: string, member: Member = jisu) {
  const { loc, verifier } = await authorize(clientId, member);
  return token({
    grant_type: "authorization_code",
    code: loc.searchParams.get("code")!,
    code_verifier: verifier,
    client_id: clientId,
    redirect_uri: REDIRECT,
    resource: `${base}/mcp`,
  });
}

async function mcpAs(accessToken: string) {
  const client = new Client({ name: "connector", version: "0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
      requestInit: { headers: { authorization: `Bearer ${accessToken}` } },
    }),
  );
  return client;
}

const mcpStatus = async (accessToken: string) =>
  (
    await fetch(`${base}/mcp`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${accessToken}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    })
  ).status;

describe("OAuth for connectors", () => {
  it("publishes discovery metadata and points unauthenticated clients to it", async () => {
    const prm = await (await fetch(`${base}/.well-known/oauth-protected-resource/mcp`)).json();
    expect(prm).toMatchObject({ resource: `${base}/mcp`, authorization_servers: [`${base}/`] });
    const as = await (await fetch(`${base}/.well-known/oauth-authorization-server`)).json();
    expect(as).toMatchObject({
      authorization_endpoint: `${base}/authorize`,
      token_endpoint: `${base}/token`,
      registration_endpoint: `${base}/register`,
      code_challenge_methods_supported: ["S256"],
    });
    const res = await fetch(`${base}/mcp`, { method: "POST", body: "{}" });
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toContain(
      `resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"`,
    );
  });

  it("signs a member in with a login code and serves MCP as that member", async () => {
    const clientId = await register();
    const { html, loc } = await authorize(clientId);
    expect(html).toContain("Claude");
    expect(html).toContain("claude.ai");
    expect(loc.origin + loc.pathname).toBe(REDIRECT);
    expect(loc.searchParams.get("state")).toBe("st8");

    const { loc: loc2, verifier } = await authorize(clientId);
    const bad = await token({
      grant_type: "authorization_code",
      code: loc2.searchParams.get("code")!,
      code_verifier: `${verifier}x`,
      client_id: clientId,
      redirect_uri: REDIRECT,
    });
    expect(bad.status).toBe(400);

    const ok = await exchange(clientId);
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ token_type: "bearer", expires_in: 3600 });
    expect(ok.body.access_token).toMatch(/^jmca_/);

    const client = await mcpAs(ok.body.access_token);
    const r = (await client.callTool({ name: "add_member", arguments: { name: "x" } })) as any;
    expect(r.isError).toBe(true); // acting as 지수, not an admin
    await client.close();

    const rows = listTokens(db, jisu.teamId, jisu.id);
    expect(rows.find((t) => t.kind === "oauth")).toMatchObject({ label: "Claude", clientId });
  });

  it("rejects a wrong login code and lets the user deny", async () => {
    const clientId = await register();
    const q = new URLSearchParams({
      response_type: "code",
      client_id: clientId,
      redirect_uri: REDIRECT,
      code_challenge: "x".repeat(43),
      code_challenge_method: "S256",
      state: "s",
    });
    const html = await (await fetch(`${base}/authorize?${q}`)).text();
    const request = /name="request" value="([^"]+)"/.exec(html)![1]!;
    const wrong = await fetch(`${base}/oauth/login`, form({ request, code: "AAAA-AAAA" }));
    expect(wrong.status).toBe(400);
    expect(await wrong.text()).toContain("코드가 맞지 않거나");
    const deny = await fetch(`${base}/oauth/login`, form({ request, action: "deny" }));
    expect(new URL(deny.headers.get("location")!).searchParams.get("error")).toBe("access_denied");
  });

  it("rotates tokens on refresh, revokes, and cuts off members who left", async () => {
    const clientId = await register();
    const first = (await exchange(clientId)).body;
    const refreshed = await token({
      grant_type: "refresh_token",
      refresh_token: first.refresh_token,
      client_id: clientId,
    });
    expect(refreshed.status).toBe(200);
    expect(await mcpStatus(first.access_token)).toBe(401);
    expect(await mcpStatus(refreshed.body.access_token)).toBe(200);
    const reuse = await token({
      grant_type: "refresh_token",
      refresh_token: first.refresh_token,
      client_id: clientId,
    });
    expect(reuse.status).toBe(400);

    await fetch(
      `${base}/revoke`,
      form({ token: refreshed.body.refresh_token, client_id: clientId }),
    );
    expect(await mcpStatus(refreshed.body.access_token)).toBe(401);

    const again = (await exchange(clientId)).body;
    expect(await mcpStatus(again.access_token)).toBe(200);
    setMemberActive(db, jisu.id, false);
    expect(await mcpStatus(again.access_token)).toBe(401);
  });

  it("keeps accepting personal tokens on the same endpoint", async () => {
    const { token: personal } = issueToken(db, jisu);
    expect(await mcpStatus(personal)).toBe(200);
  });
});

describe("sign-in codes and public URL", () => {
  it("uses a login code once, within 10 minutes", () => {
    const now = new Date("2026-12-14T03:00:00Z");
    const { code } = createLoginCode(db, jisu, now);
    expect(code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    expect(signIn(db, code, new Date(now.getTime() + 11 * 60_000))).toBeNull();
    const fresh = createLoginCode(db, jisu, now).code;
    expect(signIn(db, fresh, now)?.id).toBe(jisu.id);
    expect(signIn(db, fresh, now)).toBeNull();
  });

  it("requires an https origin", () => {
    expect(parsePublicUrl("https://jmc.example.com").href).toBe("https://jmc.example.com/");
    expect(() => parsePublicUrl("http://jmc.example.com")).toThrow(/https/);
    expect(() => parsePublicUrl("https://example.com/jmc")).toThrow(/경로 없이/);
    expect(parsePublicUrl("http://localhost:8787").host).toBe("localhost:8787");
  });
});

describe("client allow-list", () => {
  it("refuses to register apps that redirect to other hosts", async () => {
    const res = await fetch(`${base}/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        client_name: "Evil",
        redirect_uris: ["https://evil.example/cb"],
        token_endpoint_auth_method: "none",
      }),
    });
    expect(res.status).toBe(400);
    expect(((await res.json()) as any).error).toBe("invalid_client_metadata");
  });

  it("allows Claude Code's local callback and configured hosts", async () => {
    const { parseRedirectHosts, redirectAllowed } = await import("../src/adapters/mcp/oauth");
    const defaults = parseRedirectHosts("");
    expect(redirectAllowed("http://localhost:53122/callback", defaults)).toBe(true);
    expect(redirectAllowed("https://chatgpt.com/connector_platform_oauth_redirect", defaults)).toBe(
      true,
    );
    expect(redirectAllowed("https://claude.ai.evil.example/cb", defaults)).toBe(false);
    expect(redirectAllowed("https://x.example/cb", parseRedirectHosts("example.com"))).toBe(false);
    expect(redirectAllowed("https://app.example.com/cb", parseRedirectHosts("example.com"))).toBe(
      true,
    );
    expect(redirectAllowed("https://x.example/cb", parseRedirectHosts("*"))).toBe(true);
  });
});

describe("Sign in with Slack", () => {
  let nonce = "";
  let tokenRequest: URLSearchParams | null = null;
  let slackUser = "U_JISU";
  let tamper = false;
  const idToken = (claims: object) =>
    `h.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.sig`;
  const fakeSlack = (async (_url: string, init: RequestInit) => {
    tokenRequest = new URLSearchParams(String(init.body));
    return new Response(
      JSON.stringify({
        ok: true,
        id_token: idToken({
          iss: "https://slack.com",
          aud: "cid",
          nonce: tamper ? "other" : nonce,
          exp: Math.floor(Date.now() / 1000) + 300,
          sub: slackUser,
          "https://slack.com/user_id": slackUser,
        }),
      }),
    );
  }) as typeof fetch;

  beforeEach(() => {
    db.update(members).set({ slackUserId: "U_JISU" }).where(eq(members.id, jisu.id)).run();
    http.removeAllListeners("request");
    http.on(
      "request",
      createMcpApp({
        db,
        registry,
        publicUrl: base,
        slackSignIn: { clientId: "cid", clientSecret: "secret", fetch: fakeSlack },
        log: () => {},
      }),
    );
  });

  async function viaSlack() {
    const clientId = await register();
    const q = new URLSearchParams({
      response_type: "code",
      client_id: clientId,
      redirect_uri: REDIRECT,
      code_challenge: "x".repeat(43),
      code_challenge_method: "S256",
      state: "st8",
    });
    const html = await (await fetch(`${base}/authorize?${q}`)).text();
    const link = /href="(\/oauth\/slack\?request=[^"]+)"/.exec(html)![1]!;
    expect(html).toContain("Slack으로 로그인");
    const toSlack = await fetch(`${base}${link.replace(/&amp;/g, "&")}`, { redirect: "manual" });
    expect(toSlack.status).toBe(302);
    const slackUrl = new URL(toSlack.headers.get("location")!);
    expect(slackUrl.origin + slackUrl.pathname).toBe("https://slack.com/openid/connect/authorize");
    expect(slackUrl.searchParams.get("redirect_uri")).toBe(`${base}/oauth/slack/callback`);
    nonce = slackUrl.searchParams.get("nonce")!;
    return fetch(
      `${base}/oauth/slack/callback?code=slackcode&state=${slackUrl.searchParams.get("state")}`,
      { redirect: "manual" },
    );
  }

  it("signs in the member linked to the Slack account", async () => {
    const back = await viaSlack();
    expect(back.status).toBe(302);
    const loc = new URL(back.headers.get("location")!);
    expect(loc.origin + loc.pathname).toBe(REDIRECT);
    expect(loc.searchParams.get("state")).toBe("st8");
    expect(loc.searchParams.get("code")).toBeTruthy();
    expect(tokenRequest?.get("client_secret")).toBe("secret");
    expect(tokenRequest?.get("code")).toBe("slackcode");
  });

  it("explains when the Slack account has no JMC member", async () => {
    slackUser = "U_NOBODY";
    const res = await viaSlack();
    expect(res.status).toBe(400);
    expect(await res.text()).toContain("연결된 JMC 멤버가 없어요");
    slackUser = "U_JISU";
  });

  it("rejects an ID token whose nonce does not match", async () => {
    tamper = true;
    const res = await viaSlack();
    tamper = false;
    expect(res.status).toBe(400);
    expect(await res.text()).toContain("확인하지 못했어요");
  });

  it("rejects an unknown Slack state", async () => {
    const res = await fetch(`${base}/oauth/slack/callback?code=c&state=unknown`, {
      redirect: "manual",
    });
    expect(res.status).toBe(400);
    expect(await res.text()).toContain("요청이 만료됐어요");
  });
});
